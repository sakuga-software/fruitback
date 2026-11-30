import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Answer, Workspace } from './api.ts';
import {
  NEW_SITE,
  type SetupCalls,
  connectWorkspace,
  excerptShown,
  firstNoteLink,
  firstNoteOf,
  firstNotePath,
  firstWorkspace,
  leaveFor,
  noted,
  recommendedWay,
  resolveStage,
  siteNow,
  siteStage,
} from './setup-stage.ts';
import { NAME_PROBLEMS, SITE_PROBLEMS, WORKSPACE_NOT_CREATED } from './problems.ts';

/**
 * Where the setup takes a person (FRU-239), with a worker of fakes: each case says what the worker
 * answers, and the test reads the stage and what was asked of it.
 */
const account = { id: 'a1', email: 'ana@acme.dev' };
const owner: Workspace = { id: 'w1', name: 'Acme', role: 'owner' };
const member: Workspace = { id: 'w1', name: 'Acme', role: 'member' };
const site = { id: 's1', origin: 'https://staging.acme.dev', visibility: 'members' as const };

const yes = <T>(data: T): Answer<T> => ({ ok: true, data });
const no = (status: number, error = 'unavailable'): Answer<never> => ({ ok: false, status, error });

type Worker = {
  signedIn?: boolean;
  workspaces?: Workspace[];
  invitations?: Answer<never> | number;
  sites?: Answer<never> | number;
  creates?: Answer<never>;
  /** What the worker answers to the add of a site (FRU-635). */
  adds?: Answer<never>;
};

/** A worker of fakes, and the list of what the setup asked of it. */
function fake(worker: Worker): { calls: SetupCalls; asked: string[] } {
  const asked: string[] = [];
  let workspaces = worker.workspaces ?? [];
  const calls: SetupCalls = {
    me: async () => {
      asked.push('me');

      return worker.signedIn === false ? no(401, 'identity-required') : yes({ account, workspaces });
    },
    invitations: async () => {
      asked.push('invitations');
      const answer = worker.invitations ?? 0;

      return typeof answer === 'number' ? yes(Array.from({ length: answer }, () => ({}) as never)) : answer;
    },
    sites: async () => {
      asked.push('sites');
      const answer = worker.sites ?? 0;

      return typeof answer === 'number' ? yes({ sites: answer === 0 ? [] : [site] }) : answer;
    },
    site: async () => {
      asked.push('site');
      const answer = worker.sites ?? 0;
      if (typeof answer !== 'number') return answer;

      return answer === 0 ? no(404, 'not-found') : yes(site);
    },
    createWorkspace: async (name) => {
      asked.push(`create ${name}`);
      if (worker.creates !== undefined) return worker.creates;
      const made = { ...owner, name };
      workspaces = [made];

      return yes(made);
    },
    addSite: async (workspace, url) => {
      asked.push(`add ${url} to ${workspace.id}`);
      if (worker.adds !== undefined) return worker.adds;

      return yes({ ...site, id: 's2', origin: new URL(url).origin });
    },
    alone: (task) => {
      asked.push('lock');

      return task();
    },
  };

  return { calls, asked };
}

describe('where the setup takes a person (FRU-239)', () => {
  it('asks for an address when nobody is signed in, and asks nothing else', async () => {
    const { calls, asked } = fake({ signedIn: false });

    assert.deepEqual(await resolveStage(calls), { kind: 'email' });
    assert.deepEqual(asked, ['me']);
  });

  it('makes the first workspace under the lock, named after the domain, then asks for a site', async () => {
    const { calls, asked } = fake({});

    const stage = await resolveStage(calls);
    assert.equal(stage.kind, 'site');
    assert.deepEqual(asked, ['me', 'invitations', 'lock', 'me', 'create Acme', 'sites']);
  });

  it('makes no workspace for somebody an invitation waits for', async () => {
    const { calls, asked } = fake({ invitations: 1 });

    assert.deepEqual(await resolveStage(calls), { kind: 'invited' });
    assert.ok(!asked.some((each) => each.startsWith('create')));
  });

  it('makes no workspace while the invitations cannot be read', async () => {
    const { calls, asked } = fake({ invitations: no(503) });

    assert.deepEqual(await resolveStage(calls), { kind: 'unchecked', account });
    assert.ok(!asked.some((each) => each.startsWith('create')));
  });

  it('goes on when the worker has no invitations at all (404)', async () => {
    const { calls, asked } = fake({ invitations: no(404, 'not-found') });

    assert.equal((await resolveStage(calls)).kind, 'site');
    assert.ok(asked.includes('create Acme'));
  });

  it('says what the worker answered when it did not make the workspace', async () => {
    const refused = await resolveStage(fake({ creates: no(400, 'invalid-name') }).calls);
    assert.deepEqual(refused, {
      kind: 'unnamed',
      account,
      problem: 'A workspace needs a name of one line, up to 80 characters.',
    });
    const silent = await resolveStage(fake({ creates: no(503) }).calls);
    assert.equal(silent.kind === 'unnamed' && silent.problem, 'Fruitback hit an error. Try again in a moment.');
  });

  it('finds the workspace a tab before it made, under the lock, and makes none', async () => {
    const { calls, asked } = fake({});
    // The other tab made it between the first reading and the lock: the reading under the lock finds it.
    const original = calls.me;
    calls.me = async () => {
      const answer = await original();

      return answer.ok && asked.includes('lock') ? yes({ ...answer.data, workspaces: [owner] }) : answer;
    };

    assert.deepEqual(await resolveStage(calls), { kind: 'site', account, workspace: owner });
    assert.ok(!asked.some((each) => each.startsWith('create')));
    // The control: with no other tab, the same calls make it.
    const alone = fake({});
    await firstWorkspace(alone.calls, account);
    assert.ok(alone.asked.includes('create Acme'));
  });

  it('takes the name the person typed, when they type one', async () => {
    const { calls, asked } = fake({});

    await firstWorkspace(calls, account, 'Acme Studio');
    assert.ok(asked.includes('create Acme Studio'));
  });

  it('resumes at the last step when the workspace has a site', async () => {
    const stage = await resolveStage(fake({ workspaces: [owner], sites: 1 }).calls);

    assert.deepEqual(stage, { kind: 'install', account, workspace: owner, site });
  });

  it('says « unread » when the sites cannot be read, and never « no site »', async () => {
    const stage = await siteStage(fake({ sites: no(503) }).calls, account, owner);

    assert.deepEqual(stage, { kind: 'unread', account, workspace: owner });
  });

  it('sends a member of a workspace with no site to its Sites screen, and an invited person to theirs', async () => {
    const stage = await siteStage(fake({}).calls, account, member);

    assert.deepEqual(stage, { kind: 'waiting', workspace: member });
    assert.equal(leaveFor(stage), '/w/w1/sites');
    assert.equal(leaveFor({ kind: 'invited' }), '/invitations');
    // The control: the owner of the same workspace stays, at the form.
    assert.equal(leaveFor(await siteStage(fake({}).calls, account, owner)), undefined);
  });

  it('sees a first note by a count of the index, or by the day of a last note, and not on a worker of before', () => {
    const none = { new: 0, todo: 0, progress: 0, done: 0, closed: 0 };
    assert.equal(noted(site), false);
    assert.equal(noted({ ...site, notes: none }), false);
    assert.equal(noted({ ...site, notes: { ...none, done: 1 } }), true);
    assert.equal(noted({ ...site, lastNoteAt: '2026-10-14T08:00:00.000Z' }), true);
  });

  it('reads the same site again by its id, and nothing when it was not read or is gone', async () => {
    assert.deepEqual(await siteNow(fake({ sites: 1 }).calls, owner, site), site);
    assert.equal(await siteNow(fake({ sites: 0 }).calls, owner, site), undefined);
    assert.equal(await siteNow(fake({ sites: no(503) }).calls, owner, site), undefined);
  });
});

describe('the setup that takes the address of the visit (FRU-635)', () => {
  const KNOWN = 'https://staging.globex.dev';

  it('adds the site of the visit to a new workspace, once signed in, and goes to the last step', async () => {
    const { calls, asked } = fake({});

    const stage = await resolveStage(calls, () => {}, KNOWN);

    assert.equal(stage.kind, 'install');
    assert.equal(stage.kind === 'install' && stage.site.origin, KNOWN);
    assert.equal(stage.kind === 'install' && stage.fresh, true);
    assert.deepEqual(asked.slice(-2), ['sites', `add ${KNOWN} to w1`]);
  });

  it('asks nothing of a person who is not signed in, and adds nothing', async () => {
    const { calls, asked } = fake({ signedIn: false });

    assert.deepEqual(await resolveStage(calls, () => {}, KNOWN), { kind: 'email' });
    assert.deepEqual(asked, ['me']);
  });

  it('adds no site to a workspace that has one, or for a member who adds none', async () => {
    const has = fake({ workspaces: [owner], sites: 1 });
    assert.equal((await resolveStage(has.calls, () => {}, KNOWN)).kind, 'install');
    assert.ok(!has.asked.some((each) => each.startsWith('add')));

    const reads = fake({ workspaces: [member] });
    assert.equal((await resolveStage(reads.calls, () => {}, KNOWN)).kind, 'waiting');
    assert.ok(!reads.asked.some((each) => each.startsWith('add')));

    const unread = fake({ workspaces: [owner], sites: no(503) });
    assert.equal((await resolveStage(unread.calls, () => {}, KNOWN)).kind, 'unread');
    assert.ok(!unread.asked.some((each) => each.startsWith('add')));
  });

  it('opens the form on the address that the worker refused, with what it said', async () => {
    const { calls } = fake({ workspaces: [owner], adds: no(400, 'invalid-url') });

    const stage = await resolveStage(calls, () => {}, KNOWN);

    assert.equal(stage.kind, 'site');
    assert.deepEqual(stage.kind === 'site' && stage.asked, {
      url: KNOWN,
      problem: SITE_PROBLEMS['invalid-url'],
    });
  });

  it('adds the site of the visit after a workspace made by hand too', async () => {
    const { calls, asked } = fake({ workspaces: [owner] });

    const stage = await siteStage(calls, account, owner, KNOWN);

    assert.equal(stage.kind === 'install' && stage.site.origin, KNOWN);
    assert.ok(asked.includes(`add ${KNOWN} to w1`));
  });
});

describe('the setup with no question of access (FRU-610)', () => {
  it('adds a site that the members see and note, and says both values to the worker', () => {
    assert.deepEqual(NEW_SITE, { visibility: 'members', writers: 'members' });
  });

  it('recommends the extension for a site of members, and the script tag for a site that everyone sees', () => {
    assert.equal(recommendedWay(site), 'extension');
    assert.equal(recommendedWay({ visibility: 'everyone' }), 'script');
  });

  const indexed = {
    id: 'n1',
    excerpt: 'The price is hard to read.',
    page: { url: 'https://staging.acme.dev/pricing', host: 'staging.acme.dev', path: '/pricing' },
    site: { id: 's1' },
    note: 'fb_1',
    createdAt: '2026-11-06T08:00:00.000Z',
  };

  it('reads the page of one site with no count, the size a worker takes at the least', () => {
    assert.equal(firstNotePath(owner, site), '/console/workspaces/w1/notes?site=s1&limit=8&counts=none');
  });

  it('takes the note created first, whatever the order of the page', () => {
    const newer = {
      ...indexed,
      id: 'n2',
      excerpt: 'A second note',
      note: 'fb_2',
      createdAt: '2026-11-06T09:00:00.000Z',
    };
    // The order of the list says nothing: the newest first, or the other way round, or by status.
    assert.equal(firstNoteOf(yes({ notes: [indexed, newer] }))?.note, 'fb_1');
    assert.deepEqual(firstNoteOf(yes({ notes: [newer, indexed] })), {
      excerpt: 'The price is hard to read.',
      page: indexed.page,
      note: 'fb_1',
    });
    // A worker that gives no id of the widget: the note has none.
    assert.deepEqual(firstNoteOf(yes({ notes: [{ ...indexed, note: undefined }] })), {
      excerpt: indexed.excerpt,
      page: indexed.page,
    });
  });

  it('reads the element of the note, and a note with none of it is shown all the same (FRU-613)', () => {
    const element = { selector: 'price-card#pro >>> button.buy', component: 'PriceTag' };
    assert.deepEqual(firstNoteOf(yes({ notes: [{ ...indexed, ...element }] })), {
      excerpt: indexed.excerpt,
      page: indexed.page,
      note: 'fb_1',
      ...element,
    });
    // A selector and no component: a build with no name of the component.
    assert.deepEqual(firstNoteOf(yes({ notes: [{ ...indexed, selector: 'main > h1' }] })), {
      excerpt: indexed.excerpt,
      page: indexed.page,
      note: 'fb_1',
      selector: 'main > h1',
    });
    // A row from before FRU-613, or a field that is not a word: the note, with no element.
    for (const odd of [{}, { selector: '', component: '' }, { selector: 3, component: null }]) {
      assert.deepEqual(firstNoteOf(yes({ notes: [{ ...indexed, ...odd }] })), {
        excerpt: indexed.excerpt,
        page: indexed.page,
        note: 'fb_1',
      });
    }
  });

  it('has no first note when the page is not the whole list: its last note is only the 8th newest', () => {
    assert.equal(firstNoteOf(yes({ notes: [indexed], next: 'c1' })), undefined);
    // The control: the same page with no `next` is the whole list.
    assert.notEqual(firstNoteOf(yes({ notes: [indexed] })), undefined);
  });

  it('has no first note for a refusal, an empty list, or a note that is not what the index answers', () => {
    // A worker with no index (no database) answers 404 to the list.
    assert.equal(firstNoteOf(no(404, 'not-found')), undefined);
    assert.equal(firstNoteOf(yes({ notes: [] })), undefined);
    assert.equal(firstNoteOf(yes({})), undefined);
    assert.equal(firstNoteOf(yes(null)), undefined);
    assert.equal(firstNoteOf(yes({ notes: [{ ...indexed, excerpt: 3 }] })), undefined);
    assert.equal(firstNoteOf(yes({ notes: [{ ...indexed, page: { url: indexed.page.url } }] })), undefined);
    assert.equal(firstNoteOf(yes({ notes: [null] })), undefined);
    assert.equal(firstNoteOf(yes({ notes: [{ ...indexed, createdAt: 'not a date' }] })), undefined);
    assert.equal(firstNoteOf(yes({ notes: [indexed, { ...indexed, page: null }] })), undefined);
  });

  it('opens the page on the note, and draws no link to a page that is not on the site', () => {
    const first = firstNoteOf(yes({ notes: [indexed] }))!;
    assert.equal(firstNoteLink(first, site), 'https://staging.acme.dev/pricing#fruitback-note=fb_1');
    assert.equal(firstNoteLink({ ...first, note: undefined }, site), 'https://staging.acme.dev/pricing');
    const away = (url: string) => firstNoteLink({ ...first, page: { ...first.page, url } }, site);
    assert.equal(away('javascript:alert(1)'), undefined);
    assert.equal(away('https://evil.example/pricing'), undefined);
    assert.equal(away('not an address'), undefined);
  });

  it('cuts an excerpt with « … » where the index cut it, and leaves a shorter one as it is', () => {
    assert.equal(excerptShown('The price is hard to read.'), 'The price is hard to read.');
    assert.equal(excerptShown(`${'a'.repeat(63)} `), `${'a'.repeat(63)}…`);
    assert.equal(excerptShown('é'.repeat(64)), `${'é'.repeat(64)}…`);
  });
});

describe('the first workspace of a browser connected from the extension (FRU-754)', () => {
  it('makes it as the setup does, under the lock, named after the domain', async () => {
    const { calls, asked } = fake({});

    assert.deepEqual(await connectWorkspace(calls, account), { workspace: { ...owner, name: 'Acme' } });
    assert.deepEqual(asked, ['me', 'invitations', 'lock', 'me', 'create Acme']);
  });

  it('makes it on a worker that has no invitations at all', async () => {
    const { calls, asked } = fake({ invitations: no(404, 'not-found') });

    assert.deepEqual(await connectWorkspace(calls, account), { workspace: { ...owner, name: 'Acme' } });
    assert.ok(asked.includes('create Acme'));
  });

  it('makes none for an account that has one, and gives that one back', async () => {
    const { calls, asked } = fake({ workspaces: [member] });

    assert.deepEqual(await connectWorkspace(calls, account), { workspace: member });
    assert.deepEqual(asked, ['me']);
  });

  it('gives back the workspace that a press before made, when its answer failed (Kentō #6e58fc)', async () => {
    const { calls, asked } = fake({});
    const made = await connectWorkspace(calls, account);
    const again = await connectWorkspace(calls, account);

    assert.deepEqual(again, made);
    assert.equal(asked.filter((each) => each.startsWith('create')).length, 1);
  });

  it('makes none for somebody an invitation waits for, nor while the invitations cannot be read', async () => {
    for (const invitations of [1, no(503)]) {
      const { calls, asked } = fake({ invitations });

      assert.equal(await connectWorkspace(calls, account), undefined);
      assert.ok(!asked.some((each) => each.startsWith('create')), JSON.stringify(asked));
    }
  });

  it('says why when the worker did not make it', async () => {
    const refused = fake({ creates: no(400, 'invalid-name') });
    assert.deepEqual(await connectWorkspace(refused.calls, account), { problem: NAME_PROBLEMS['invalid-name'] });
    const failed = fake({ creates: no(409, 'conflict') });
    assert.deepEqual(await connectWorkspace(failed.calls, account), { problem: WORKSPACE_NOT_CREATED });
  });
});
