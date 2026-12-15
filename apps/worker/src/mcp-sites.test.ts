import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { MAX_KEY_SITES } from './agent-keys.ts';
import { SITES_LISTED, SITE_TOOLS_NAMES } from './agent-site-tools.ts';
import { type World, callOn, memberOf, signInTo, workspaceIn, worlds } from './console-world.fixture.ts';
import { rowsOf } from './postgres.fixture.ts';
import { ADDS_PER_ACCOUNT } from './session-site-add.ts';
import { AGENT_WRITE_LIMIT } from './agent-tools.ts';

/**
 * The tools of the sites of `/mcp` (FRU-780): a key with the right `manageSites` lists, reads,
 * creates and changes the sites of its workspace, through the route `/mcp`, while its member may
 * manage the sites.
 */

const open = worlds();

type Rpc = { status: number; body: any };

/**
 * Alice owns Acme and its sites `shop` and `blog`, and a REST connector `hook`. Bob is an admin of
 * Acme. Mallory owns Globex, with a REST connector of her own. The keys name `shop` only.
 */
async function acme() {
  const world = await open();
  const alice = await signInTo(world, 'alice@acme.dev');
  const workspace = await workspaceIn(world, alice.token, 'Acme');
  const shop = await world.accounts.addSite(workspace, { origin: 'https://shop.acme.dev', visibility: 'members' });
  const blog = await world.accounts.addSite(workspace, { origin: 'https://blog.acme.dev', visibility: 'members' });
  const hook = await world.accounts.addConnector(workspace, { kind: 'rest', label: 'hooks.acme.dev', sealed: 'x' });
  const bob = await signInTo(world, 'bob@acme.dev');
  await memberOf(world, workspace, bob.id, 'admin');
  const mallory = await signInTo(world, 'mallory@globex.dev');
  const globex = await workspaceIn(world, mallory.token, 'Globex');
  const theirs = await world.accounts.addConnector(globex, { kind: 'rest', label: 'hooks.globex.dev', sealed: 'y' });

  const base = `/console/workspaces/${workspace}`;
  const key = async (
    body: Record<string, unknown> = {},
    by: { token: string } = alice,
  ): Promise<{ id: string; secret: string }> => {
    const made = await callOn(world, 'POST', `${base}/agent-keys`, {
      token: by.token,
      body: { name: 'Claude on CI', rights: 'read', sites: [shop.id], ...body },
    });
    assert.equal(made.status, 201, await made.clone().text());

    return (await made.json()) as { id: string; secret: string };
  };
  const keySites = async (id: string): Promise<string[]> => {
    const listed = await callOn(world, 'GET', `${base}/agent-keys`, { token: alice.token });
    const keys = ((await listed.json()) as { keys: { id: string; sites: { id: string }[] }[] }).keys;

    return (keys.find((each) => each.id === id)?.sites ?? []).map((site) => site.id);
  };
  const writesOf = async (id: string): Promise<any[]> => {
    const listed = await callOn(world, 'GET', `${base}/agent-keys/${id}/writes`, { token: alice.token });
    assert.equal(listed.status, 200, await listed.clone().text());

    return ((await listed.json()) as { writes: any[] }).writes;
  };
  const origins = async (): Promise<string[]> => (await world.accounts.sites(workspace)).map((site) => site.origin);

  return { world, alice, bob, workspace, base, shop, blog, hook, theirs, key, keySites, writesOf, origins };
}

let next = 1;

function rpc(world: World, key: string, method: string, params: Record<string, unknown> = {}): Promise<Rpc> {
  return callOn(world, 'POST', '/mcp', {
    origin: null,
    token: key,
    body: { jsonrpc: '2.0', id: next++, method, params },
  }).then(async (response) => ({ status: response.status, body: await response.json() }));
}

/** What a tool answered: its content, or the text of its error. */
async function answered(world: World, key: string, name: string, args: Record<string, unknown>): Promise<any> {
  const answer = await rpc(world, key, 'tools/call', { name, arguments: args });
  assert.equal(answer.status, 200);
  if (answer.body.result?.isError === true) return answer.body.result.content[0].text as string;
  assert.ok(answer.body.result, JSON.stringify(answer.body));

  return answer.body.result.structuredContent;
}

const toolsOf = async (world: World, key: string): Promise<string[]> =>
  (await rpc(world, key, 'tools/list')).body.result.tools.map((tool: { name: string }) => tool.name);

describe('the right « sites » of an agent key (FRU-780)', () => {
  it('gives no tool of the sites to a key made without it, and refuses a call of one', async () => {
    const { world, key, origins } = await acme();
    const reader = await key();
    const writer = await key({ rights: 'write', name: 'Writer' });

    for (const each of [reader, writer]) {
      const tools = await toolsOf(world, each.secret);
      assert.ok(tools.includes('list_notes'));
      for (const name of SITE_TOOLS_NAMES) assert.ok(!tools.includes(name), name);
      const called = await rpc(world, each.secret, 'tools/call', {
        name: 'create_site',
        arguments: { origin: 'https://new.acme.dev' },
      });
      assert.equal(called.body.error?.message, 'Unknown tool: create_site');
    }
    assert.ok(!(await origins()).includes('https://new.acme.dev'));
  });

  it('takes the tools back from a key whose member is now a plain member, and gives them again to an admin', async () => {
    const { world, bob, workspace, key, origins } = await acme();
    const made = await key({ manageSites: true }, bob);
    for (const name of SITE_TOOLS_NAMES) assert.ok((await toolsOf(world, made.secret)).includes(name), name);

    const demote = (role: string) =>
      rowsOf(
        world.database,
        `UPDATE member SET role = '${role}' WHERE "organizationId" = '${workspace}' AND "userId" = '${bob.id}'`,
      );
    await demote('member');
    const tools = await toolsOf(world, made.secret);
    assert.ok(tools.includes('list_notes'), 'the key still reads');
    for (const name of SITE_TOOLS_NAMES) assert.ok(!tools.includes(name), name);
    const called = await rpc(world, made.secret, 'tools/call', {
      name: 'create_site',
      arguments: { origin: 'https://new.acme.dev' },
    });
    assert.equal(called.body.error?.message, 'Unknown tool: create_site');
    assert.ok(!(await origins()).includes('https://new.acme.dev'));

    await demote('admin');
    assert.ok((await toolsOf(world, made.secret)).includes('create_site'));
  });

  it('refuses a right sites that is not a boolean, and says the right of each key', async () => {
    const { world, alice, base, shop, key } = await acme();
    const refused = await callOn(world, 'POST', `${base}/agent-keys`, {
      token: alice.token,
      body: { name: 'CI', rights: 'read', sites: [shop.id], manageSites: 'yes' },
    });
    assert.equal(refused.status, 400);
    assert.deepEqual(await refused.json(), { error: 'invalid-manage-sites' });

    await key();
    await key({ manageSites: true, name: 'Manager' });
    const listed = await callOn(world, 'GET', `${base}/agent-keys`, { token: alice.token });
    const keys = ((await listed.json()) as { keys: { name: string; manageSites: boolean }[] }).keys;
    assert.deepEqual(
      keys.map(({ name, manageSites }) => ({ name, manageSites })),
      [
        { name: 'Claude on CI', manageSites: false },
        { name: 'Manager', manageSites: true },
      ],
    );
  });
});

describe('list_sites and get_site (FRU-780)', () => {
  it('lists every site of the workspace, says which ones the key reads, and never the key of a site', async () => {
    const { world, shop, blog, key } = await acme();
    const made = await key({ manageSites: true });

    const listed = await answered(world, made.secret, 'list_sites', {});
    assert.equal(listed.total, 2);
    assert.equal(listed.next, undefined);
    const byId = Object.fromEntries(listed.sites.map((site: any) => [site.id, site]));
    assert.equal(byId[shop.id].inKey, true);
    assert.equal(byId[blog.id].inKey, false);
    assert.equal(byId[blog.id].origin, 'https://blog.acme.dev');
    assert.equal(byId[blog.id].visibility, 'members');
    assert.equal(byId[blog.id].destination, null);
    assert.ok(!('identityKey' in byId[blog.id]));

    const searched = await answered(world, made.secret, 'list_sites', { q: 'blog' });
    assert.deepEqual(
      searched.sites.map((site: any) => site.id),
      [blog.id],
    );

    const one = await answered(world, made.secret, 'get_site', { id: blog.id });
    assert.equal(one.site.id, blog.id);
    assert.ok(Array.isArray(one.site.statuses));
    assert.ok(!('identityKey' in one.site));
    assert.equal(
      await answered(world, made.secret, 'get_site', { id: 'site_none' }),
      'No site of this workspace has this id.',
    );
  });

  it('lists the sites 50 at a time, with the cursor of the next page', async () => {
    const { world, workspace, key } = await acme();
    for (let index = 0; index < SITES_LISTED; index += 1) {
      await world.accounts.addSite(workspace, { origin: `https://p${index}.acme.dev`, visibility: 'members' });
    }
    const made = await key({ manageSites: true });

    const first = await answered(world, made.secret, 'list_sites', {});
    assert.equal(first.total, SITES_LISTED + 2);
    assert.equal(first.sites.length, SITES_LISTED);
    assert.equal(first.next, String(SITES_LISTED));
    const second = await answered(world, made.secret, 'list_sites', { cursor: first.next });
    assert.equal(second.sites.length, 2);
    assert.equal(second.next, undefined);
    const ids = new Set([...first.sites, ...second.sites].map((site: any) => site.id));
    assert.equal(ids.size, SITES_LISTED + 2);
    assert.equal(await answered(world, made.secret, 'list_sites', { cursor: 'x' }), 'Invalid offset.');
  });

  it('gives no site of another workspace', async () => {
    const { world, key } = await acme();
    const made = await key({ manageSites: true });
    const mallory = await signInTo(world, 'mallory2@globex.dev');
    const globex = await workspaceIn(world, mallory.token, 'Globex 2');
    const theirs = await world.accounts.addSite(globex, { origin: 'https://globex.dev', visibility: 'members' });

    assert.equal(
      await answered(world, made.secret, 'get_site', { id: theirs.id }),
      'No site of this workspace has this id.',
    );
    const listed = await answered(world, made.secret, 'list_sites', {});
    assert.ok(!listed.sites.some((site: any) => site.id === theirs.id));
  });
});

describe('create_site (FRU-780)', () => {
  it('creates a site that its members see, adds it to the key, and logs it', async () => {
    const { world, key, keySites, writesOf } = await acme();
    const made = await key({ manageSites: true });

    const created = await answered(world, made.secret, 'create_site', { origin: 'https://staging.acme.dev/some/page' });
    assert.equal(created.created, true);
    assert.equal(created.site.origin, 'https://staging.acme.dev');
    assert.equal(created.site.visibility, 'members');
    assert.equal(created.site.inKey, true);
    assert.equal(created.warning, undefined);
    assert.ok((await keySites(made.id)).includes(created.site.id));
    // The next request reads the notes of the new site.
    const notes = await answered(world, made.secret, 'list_notes', { site: created.site.id });
    assert.deepEqual(notes.notes, []);

    const [write] = await writesOf(made.id);
    assert.equal(write.action, 'site-create');
    assert.equal(write.site, created.site.id);
  });

  it('gives back a site of the workspace that exists, as it is, and never adds it to the key', async () => {
    const { world, blog, key, keySites, writesOf } = await acme();
    await world.accounts.setSiteVisibility(blog.workspaceId, blog.id, 'everyone');
    const made = await key({ manageSites: true });

    const given = await answered(world, made.secret, 'create_site', { origin: 'https://blog.acme.dev' });
    assert.equal(given.created, false);
    assert.equal(given.site.id, blog.id);
    assert.equal(given.site.visibility, 'everyone');
    assert.equal(given.site.inKey, false);
    assert.ok(!(await keySites(made.id)).includes(blog.id));
    assert.equal(
      await answered(world, made.secret, 'list_notes', { site: blog.id }),
      'No site of this key has this id.',
    );
    assert.deepEqual(await writesOf(made.id), []);
  });

  it('gives back a site that exists without a write of the key, so the last write of the minute stays', async () => {
    const { world, shop, key } = await acme();
    const made = await key({ manageSites: true });
    for (let index = 1; index < AGENT_WRITE_LIMIT; index += 1) {
      const changed = await answered(world, made.secret, 'update_site', { id: shop.id, visibility: 'members' });
      assert.equal(changed.site.id, shop.id, `write ${index}`);
    }

    const given = await answered(world, made.secret, 'create_site', { origin: 'https://blog.acme.dev' });
    assert.equal(given.created, false);
    const last = await answered(world, made.secret, 'update_site', { id: shop.id, visibility: 'everyone' });
    assert.equal(last.site.visibility, 'everyone');
  });

  it('refuses an origin that is not over https, but takes localhost', async () => {
    const { world, key, origins } = await acme();
    const made = await key({ manageSites: true });

    for (const origin of ['http://staging.acme.dev', 'ftp://acme.dev', 'not an address', 'javascript:alert(1)']) {
      assert.equal(
        await answered(world, made.secret, 'create_site', { origin }),
        'Invalid origin: an address over https, or over http on localhost.',
        origin,
      );
    }
    assert.equal(
      await answered(world, made.secret, 'create_site', { origin: 'https://x.acme.dev', name: 'X' }),
      'Unknown argument: name. create_site takes origin.',
    );
    assert.deepEqual((await origins()).sort(), ['https://blog.acme.dev', 'https://shop.acme.dev']);

    const local = await answered(world, made.secret, 'create_site', { origin: 'http://localhost:5177' });
    assert.equal(local.site.origin, 'http://localhost:5177');
  });

  it('creates 10 sites an hour for the member of the key, and writes nothing after', async () => {
    assert.equal(ADDS_PER_ACCOUNT, 10);
    const { world, key, origins } = await acme();
    const made = await key({ manageSites: true });

    for (let index = 0; index < ADDS_PER_ACCOUNT; index += 1) {
      const created = await answered(world, made.secret, 'create_site', { origin: `https://s${index}.acme.dev` });
      assert.equal(created.created, true, `site ${index}`);
    }
    assert.equal(
      await answered(world, made.secret, 'create_site', { origin: 'https://one-more.acme.dev' }),
      `The member of this key added ${ADDS_PER_ACCOUNT} sites in the last hour. Try again later.`,
    );
    assert.ok(!(await origins()).includes('https://one-more.acme.dev'));

    // The counter is the one of the member: a second key of the same member has no more.
    const second = await key({ manageSites: true, name: 'Second' });
    assert.equal(
      await answered(world, second.secret, 'create_site', { origin: 'https://two-more.acme.dev' }),
      `The member of this key added ${ADDS_PER_ACCOUNT} sites in the last hour. Try again later.`,
    );
  });

  it('creates the site of a key that names 20 sites, and says that the key does not read it', async () => {
    assert.equal(MAX_KEY_SITES, 20);
    const { world, workspace, shop, key, keySites } = await acme();
    const others = [];
    for (let index = 1; index < MAX_KEY_SITES; index += 1) {
      others.push(
        await world.accounts.addSite(workspace, { origin: `https://k${index}.acme.dev`, visibility: 'members' }),
      );
    }
    const made = await key({ manageSites: true, sites: [shop.id, ...others.map((site) => site.id)] });
    assert.equal((await keySites(made.id)).length, MAX_KEY_SITES);

    const created = await answered(world, made.secret, 'create_site', { origin: 'https://one-too-many.acme.dev' });
    assert.equal(created.created, true);
    assert.equal(created.site.inKey, false);
    assert.match(created.warning, new RegExp(`names ${MAX_KEY_SITES} sites already`));
    assert.equal((await keySites(made.id)).length, MAX_KEY_SITES);
    assert.ok(!(await keySites(made.id)).includes(created.site.id));
  });
});

describe('update_site (FRU-780)', () => {
  it('changes the visibility, the destination and the statuses of a site of the key, and logs it', async () => {
    const { world, workspace, shop, hook, key, writesOf } = await acme();
    const made = await key({ manageSites: true });

    const changed = await answered(world, made.secret, 'update_site', {
      id: shop.id,
      visibility: 'everyone',
      destination: { connector: hook.id },
      statuses: [{ source: 'own', key: 'waiting', name: 'Waiting', stage: 'todo' }],
    });
    assert.equal(changed.site.visibility, 'everyone');
    assert.equal(changed.site.destination.connector, hook.id);
    assert.equal(changed.site.destination.label, 'REST API · hooks.acme.dev');

    const site = await world.accounts.site(workspace, shop.id);
    assert.equal(site?.visibility, 'everyone');
    assert.deepEqual(
      site?.destinations.map((place) => place.connector),
      [hook.id],
    );
    const statuses = await world.accounts.siteStatuses(workspace, shop.id);
    assert.ok(statuses?.some((status) => status.key === 'waiting' && status.name === 'Waiting'));
    const [write] = await writesOf(made.id);
    assert.equal(write.action, 'site-update');
    assert.equal(write.site, shop.id);

    const cleared = await answered(world, made.secret, 'update_site', { id: shop.id, destination: null });
    assert.equal(cleared.site.destination, null);
  });

  it('refuses a destination of another workspace, and then changes nothing', async () => {
    const { world, workspace, shop, theirs, key, writesOf } = await acme();
    const made = await key({ manageSites: true });

    assert.match(
      await answered(world, made.secret, 'update_site', {
        id: shop.id,
        visibility: 'everyone',
        destination: { connector: theirs.id },
      }),
      /^Invalid destination/,
    );
    const site = await world.accounts.site(workspace, shop.id);
    assert.equal(site?.visibility, 'members');
    assert.deepEqual(site?.destinations, []);
    assert.deepEqual(await writesOf(made.id), []);
  });

  it('refuses a site that the key does not name, a status of another source and a bad visibility', async () => {
    const { world, workspace, shop, blog, theirs, key } = await acme();
    const made = await key({ manageSites: true });

    assert.equal(
      await answered(world, made.secret, 'update_site', { id: blog.id, visibility: 'everyone' }),
      'No site of this key has this id. A key changes only the sites it names.',
    );
    assert.match(
      await answered(world, made.secret, 'update_site', {
        id: shop.id,
        statuses: [{ source: theirs.id, key: 'done', stage: 'done' }],
      }),
      /unknown-source/,
    );
    assert.match(
      await answered(world, made.secret, 'update_site', {
        id: shop.id,
        statuses: [{ source: 'own', key: 'new', stage: 'done' }],
      }),
      /built-in-stage/,
    );
    assert.match(
      await answered(world, made.secret, 'update_site', { id: shop.id, visibility: 'public' }),
      /^Invalid visibility/,
    );
    assert.equal((await world.accounts.site(workspace, blog.id))?.visibility, 'members');
    assert.equal((await world.accounts.site(workspace, shop.id))?.visibility, 'members');
  });
});
