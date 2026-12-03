import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'vitest';
import { CONSENT_DAYS, type Note, canonicalizePageUrl } from '@fruitback/shared';
import { noteFixture } from '@fruitback/shared/note.fixture';
import { type ConsentReads, SEND_TIMEOUT_MS, apiHostOf, createFunnel, funnelNotice, funnelOn } from './analytics.ts';
import { signUpProviderOf } from './auth.ts';
import { isCloudWorker } from './pair-page.ts';
import { type World, callOn, memberOf, signInTo, workspaceIn, worlds } from './console-world.fixture.ts';
import { DEFAULT_POSTHOG_HOST, POSTHOG_HOST_REFUSED, POSTHOG_PERSONAL_KEY_REFUSED, readConfig } from './env.ts';
import { envWith } from './auth-worker.fixture.ts';
import { ADMIN_PATH } from './instance-admin.ts';
import { createPostgresNoteStore } from './notes-postgres.ts';
import { createMemoryAttachmentStore } from './attachments-memory.fixture.ts';
import { forgetSeen } from './site-seen.ts';
import { forgetFirstNotes } from './first-note.ts';
import { rowsOf } from './postgres.fixture.ts';

/**
 * The funnel of Fruitback Cloud (FRU-755): the steps of the server, sent to a PostHog of this file.
 * No case calls a real PostHog, and no key here is a real one.
 */

/** The host of the worker of the Cloud: `isCloudWorker` reads it. */
const CLOUD = 'https://api.fruitback.com';
/** A key of the shape of PostHog's, which no project has. */
const KEY = 'phc_test_key_of_no_project';
const CLOUD_ENV = { FRUITBACK_PUBLIC_URL: CLOUD, FRUITBACK_POSTHOG_KEY: KEY };
const ACME = 'https://acme.dev';
const DAY = 86_400_000;

const open = worlds();

afterEach(() => {
  forgetSeen();
  forgetFirstNotes();
});

type Sent = { url: string; headers: Headers; body: Record<string, unknown> & { properties?: Record<string, unknown> } };

/** A PostHog of this file: it keeps every call, and answers what `answer` says. */
function posthog(answer: (signal: AbortSignal | undefined) => Promise<Response> = async () => new Response('{}')) {
  const sent: Sent[] = [];
  const http = (async (input: string | URL | Request, init?: RequestInit) => {
    sent.push({
      url: String(input),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)) as Sent['body'],
    });

    return answer(init?.signal ?? undefined);
  }) as typeof fetch;

  return { sent, http };
}

/** A console of the Cloud, or of a self-host: Alice signed in, with a workspace and a site. */
async function aWorld(env: Record<string, string>, answer?: Parameters<typeof posthog>[0]) {
  const fake = posthog(answer);
  const base = await open({ env: { FRUITBACK_STORE: 'postgres', ...env }, posthog: fake.http });
  const world: World = {
    ...base,
    context: {
      ...base.context,
      store: createPostgresNoteStore(base.database),
      attachments: createMemoryAttachmentStore(),
      connectStore: base.connectStore,
    },
  };

  return { world, ...fake };
}

async function aSiteOf(world: World, token: string, workspace: string): Promise<string> {
  const added = await callOn(world, 'POST', `/console/workspaces/${workspace}/sites`, {
    token,
    body: { url: ACME, visibility: 'everyone', writers: 'anyone' },
  });
  assert.equal(added.status, 201, await added.clone().text());

  return ((await added.json()) as { id: string }).id;
}

function noteOn(site: string, id: string): Note {
  const note = noteFixture({ id, page: { url: canonicalizePageUrl(`${ACME}/pricing`), path: '/pricing' } });

  return { ...note, client: { id: site, name: 'Acme' } };
}

const events = (sent: Sent[]) => sent.map((each) => each.body.event);

describe('where the funnel sends, read from the environment (FRU-755)', () => {
  it('is off with no key, and on with a key and the default host of the EU region', () => {
    const off = readConfig(envWith({ FRUITBACK_PUBLIC_URL: CLOUD }));
    assert.ok(off.ok);
    assert.equal(off.config.posthog, undefined);

    const on = readConfig(envWith({ ...CLOUD_ENV, FRUITBACK_POSTHOG_PERSONAL_KEY: ' 12345:phx_personal ' }));
    assert.ok(on.ok);
    assert.deepEqual(on.config.posthog, {
      key: KEY,
      host: DEFAULT_POSTHOG_HOST,
      deletion: { project: '12345', key: 'phx_personal' },
    });
    for (const value of ['phx_personal', 'abc:phx_personal', '12345:']) {
      const refused = readConfig(envWith({ ...CLOUD_ENV, FRUITBACK_POSTHOG_PERSONAL_KEY: value }));
      assert.deepEqual(refused, { ok: false, missing: [POSTHOG_PERSONAL_KEY_REFUSED] }, value);
    }
    assert.equal(DEFAULT_POSTHOG_HOST, 'https://eu.i.posthog.com');
  });

  it('refuses a host that is not an https:// address with no path, and never falls back to the default', () => {
    for (const host of [
      'http://eu.i.posthog.com',
      'eu.i.posthog.com',
      'https://eu.i.posthog.com/i/v0',
      'https://a@b.c',
    ]) {
      const result = readConfig(envWith({ ...CLOUD_ENV, FRUITBACK_POSTHOG_HOST: host }));
      assert.deepEqual(result, { ok: false, missing: [POSTHOG_HOST_REFUSED] }, host);
    }
    const proxy = readConfig(envWith({ ...CLOUD_ENV, FRUITBACK_POSTHOG_HOST: 'https://ph.fruitback.com/' }));
    assert.ok(proxy.ok);
    assert.equal(proxy.config.posthog?.host, 'https://ph.fruitback.com');
  });

  it('sends only from the host of the Cloud, and a self-host with a key says at boot that it sends nothing', () => {
    const posthog = { key: KEY, host: DEFAULT_POSTHOG_HOST };
    assert.deepEqual(funnelOn({ posthog, publicUrl: CLOUD }), posthog);
    assert.equal(funnelOn({ posthog, publicUrl: 'https://feedback.acme.dev' }), undefined);
    assert.equal(funnelOn({ posthog, publicUrl: undefined }), undefined);
    assert.equal(funnelOn({ posthog: undefined, publicUrl: CLOUD }), undefined);

    assert.equal(funnelNotice({ posthog: undefined, publicUrl: 'https://feedback.acme.dev' }), undefined);
    const notice = funnelNotice({ posthog, publicUrl: 'https://feedback.acme.dev' }) ?? '';
    assert.match(notice, /not Fruitback Cloud: the funnel sends nothing/);
    assert.equal(notice.includes(KEY), false, 'the boot never writes the key');
    assert.equal(
      funnelNotice({ posthog, publicUrl: CLOUD }),
      `[fruitback] the funnel sends its steps to ${DEFAULT_POSTHOG_HOST}`,
    );
  });

  it('knows the worker of the Cloud by the host of its public address, and nothing else', () => {
    assert.equal(isCloudWorker(CLOUD), true);
    assert.equal(isCloudWorker(`${CLOUD}/`), true);
    for (const other of ['https://feedback.acme.dev', 'https://api.fruitback.com.acme.dev', 'https://fruitback.com']) {
      assert.equal(isCloudWorker(other), false, other);
    }
    assert.equal(isCloudWorker(undefined), false);
  });

  it('asks the API of PostHog on the host of its region, and a proxy as it is', () => {
    assert.equal(apiHostOf('https://eu.i.posthog.com'), 'https://eu.posthog.com');
    assert.equal(apiHostOf('https://us.i.posthog.com'), 'https://us.posthog.com');
    assert.equal(apiHostOf('https://ph.fruitback.com'), 'https://ph.fruitback.com');
  });

  it('names the provider of a new account from the way back, and the e-mail when none', () => {
    assert.equal(signUpProviderOf({ params: { id: 'github' } }), 'github');
    assert.equal(signUpProviderOf({ params: { id: 'google' } }), 'google');
    assert.equal(signUpProviderOf({ params: { id: 'gitlab' } }), 'email');
    assert.equal(signUpProviderOf({}), 'email');
    assert.equal(signUpProviderOf(null), 'email');
  });
});

describe('a step of the funnel, against a PostHog of this file (FRU-755)', () => {
  const SETTINGS = { key: KEY, host: DEFAULT_POSTHOG_HOST };
  /** The answers of `who`, given at `at` (ms), `null` for no date: by default a day ago, within their 180 days. */
  const consents = (
    who: Record<string, 'granted' | 'denied'>,
    owner?: string,
    at: number | null = Date.now() - DAY,
  ): ConsentReads => {
    const answerOf = (account: string) => {
      const consent = who[account];

      return consent === undefined ? undefined : { consent, ...(at === null ? {} : { at }) };
    };

    return {
      analyticsAnswerOf: async (account) => answerOf(account),
      ownerConsentOf: async () => (owner === undefined ? undefined : { account: owner, ...answerOf(owner) }),
    };
  };

  it('names the account and its workspace when the person consented, and nobody when not', async () => {
    const fake = posthog();
    const funnel = createFunnel(SETTINGS, {
      accounts: consents({ acc_yes: 'granted', acc_no: 'denied' }),
      http: fake.http,
    });
    funnel.step({ event: 'site_added', account: 'acc_yes', workspace: 'ws_1', from: 'console' });
    funnel.step({ event: 'site_added', account: 'acc_no', workspace: 'ws_2', from: 'extension' });
    funnel.step({ event: 'site_added', account: 'acc_silent', workspace: 'ws_3', from: 'console' });
    await funnel.settled();

    assert.deepEqual(
      fake.sent.map((each) => each.url),
      Array(3).fill(`${DEFAULT_POSTHOG_HOST}/i/v0/e/`),
    );
    const [yes, no, silent] = fake.sent.map((each) => each.body);
    assert.equal(yes?.api_key, KEY);
    assert.equal(yes?.distinct_id, 'acc_yes');
    assert.deepEqual(yes?.properties, {
      from: 'console',
      $groups: { workspace: 'ws_1' },
      $lib: 'fruitback-worker',
      $geoip_disable: true,
    });
    for (const [each, account, workspace, from] of [
      [no, 'acc_no', 'ws_2', 'extension'],
      [silent, 'acc_silent', 'ws_3', 'console'],
    ] as const) {
      assert.match(String(each?.distinct_id), /^[0-9a-f-]{36}$/);
      assert.deepEqual(each?.properties, {
        from,
        $process_person_profile: false,
        $lib: 'fruitback-worker',
        $geoip_disable: true,
      });
      const text = JSON.stringify(each);
      assert.equal(text.includes(account), false, `${account} is in a step it did not consent to`);
      assert.equal(text.includes(workspace), false, `${workspace} is in a step its person did not consent to`);
    }
    assert.notEqual(no?.distinct_id, silent?.distinct_id, 'a random id is used once');
  });

  it('takes the consent of the owner of the workspace for a step of a site', async () => {
    const fake = posthog();
    const granted = createFunnel(SETTINGS, {
      accounts: consents({ acc_owner: 'granted' }, 'acc_owner'),
      http: fake.http,
    });
    granted.step({ event: 'first_note', workspace: 'ws_1', channel: 'script' });
    const refused = createFunnel(SETTINGS, {
      accounts: consents({ acc_owner: 'denied' }, 'acc_owner'),
      http: fake.http,
    });
    refused.step({ event: 'widget_first_seen', workspace: 'ws_1', way: 'extension' });
    await Promise.all([granted.settled(), refused.settled()]);

    assert.equal(fake.sent[0]?.body.distinct_id, 'acc_owner');
    assert.deepEqual(fake.sent[0]?.body.properties?.$groups, { workspace: 'ws_1' });
    assert.equal(fake.sent[0]?.body.properties?.channel, 'script');
    assert.equal(JSON.stringify(fake.sent[1]).includes('acc_owner'), false);
    assert.equal(JSON.stringify(fake.sent[1]).includes('ws_1'), false);
    assert.equal(fake.sent[1]?.body.properties?.way, 'extension');
  });

  // FRU-772: the console and the worker hold an answer for the same 180 days (`CONSENT_DAYS`).
  it('names nobody on an answer older than 180 days, as the console asks again then', async () => {
    const now = Date.parse('2026-12-01T10:00:00.000Z');
    /** Who the step of an account and the step of a site name, with answers given at `at`. */
    const named = async (at: number | null) => {
      const fake = posthog();
      const funnel = createFunnel(SETTINGS, {
        accounts: consents({ acc_owner: 'granted' }, 'acc_owner', at),
        http: fake.http,
        now: () => now,
      });
      funnel.step({ event: 'site_added', account: 'acc_owner', workspace: 'ws_1', from: 'console' });
      funnel.step({ event: 'first_note', workspace: 'ws_1', channel: 'script' });
      await funnel.settled();

      return fake.sent.map((each) => {
        const text = JSON.stringify(each.body);
        if (text.includes('acc_owner') || text.includes('ws_1')) return each.body.distinct_id;
        assert.equal(each.body.properties?.$process_person_profile, false);

        return 'nobody';
      });
    };

    assert.deepEqual(await named(now - 179 * DAY), ['acc_owner', 'acc_owner'], 'within its 180 days');
    assert.deepEqual(await named(now - CONSENT_DAYS * DAY + 1), ['acc_owner', 'acc_owner'], 'its last instant');
    assert.deepEqual(await named(now - CONSENT_DAYS * DAY), ['nobody', 'nobody'], 'at 180 days');
    assert.deepEqual(await named(now - 181 * DAY), ['nobody', 'nobody'], 'an acceptance of 181 days');
    assert.deepEqual(await named(null), ['nobody', 'nobody'], 'an acceptance of no known age');
  });

  it('returns before PostHog answers, and says a failure or a send past 2 s in one line of the log', async () => {
    const lines: string[] = [];
    const log = { error: (line: string) => lines.push(line) };
    const hanging = posthog(
      (signal) =>
        new Promise((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason), { once: true })),
    );
    const funnel = createFunnel(SETTINGS, { accounts: consents({}), http: hanging.http, log });
    const started = Date.now();
    funnel.step({ event: 'workspace_created', account: 'acc_1', workspace: 'ws_1' });
    assert.ok(Date.now() - started < 50, 'step waited for PostHog');
    await funnel.settled();
    assert.ok(Date.now() - started >= SEND_TIMEOUT_MS - 50);
    assert.deepEqual(lines, [
      `[fruitback] the funnel did not send workspace_created: no answer in ${SEND_TIMEOUT_MS} ms`,
    ]);

    const down = posthog(async () => new Response('down', { status: 503 }));
    const failing = createFunnel(SETTINGS, { accounts: consents({}), http: down.http, log });
    failing.step({ event: 'account_created', account: 'acc_1', provider: 'email' });
    await failing.settled();
    assert.equal(lines[1], '[fruitback] the funnel did not send account_created: PostHog answered 503');
    assert.equal(down.sent.length, 1, 'a failure is not sent again');
  });

  it('deletes a person with the personal key only, on the host of the API', async () => {
    const fake = posthog();
    createFunnel(SETTINGS, { accounts: consents({}), http: fake.http }).forget('acc_gone');
    const funnel = createFunnel(
      { ...SETTINGS, deletion: { project: '12345', key: 'phx_delete_only' } },
      { accounts: consents({}), http: fake.http },
    );
    funnel.forget('acc_gone');
    await funnel.settled();

    assert.equal(fake.sent.length, 1, 'no personal key, no deletion');
    assert.equal(fake.sent[0]?.url, 'https://eu.posthog.com/api/projects/12345/persons/bulk_delete/');
    assert.equal(fake.sent[0]?.headers.get('Authorization'), 'Bearer phx_delete_only');
    assert.deepEqual(fake.sent[0]?.body, { distinct_ids: ['acc_gone'], delete_events: true });
  });
});

describe('the funnel of a worker, through its routes (FRU-755)', () => {
  /** The steps of a new team on a worker of `env`, and what `GET /analytics` answers there. */
  const play = async (env: Record<string, string>) => {
    const { world, sent } = await aWorld(env);
    const alice = await signInTo(world, 'alice@acme.dev');
    const workspace = await workspaceIn(world, alice.token);
    await aSiteOf(world, alice.token, workspace);
    const analytics = await callOn(world, 'GET', '/analytics', { origin: 'https://fruitback.com' });
    await world.funnel.settled();

    return { sent, analytics };
  };

  it('sends nothing and gives no target from a self-hosted worker with a key', async () => {
    const selfHosted = await play({ FRUITBACK_PUBLIC_URL: 'https://feedback.acme.dev', FRUITBACK_POSTHOG_KEY: KEY });
    assert.equal(selfHosted.analytics.status, 404);
    assert.deepEqual(await selfHosted.analytics.json(), { error: 'not-found' });
    assert.deepEqual(selfHosted.sent, [], 'a self-hosted worker sent a step');
  });

  it('gives the target and sends the steps from the worker of the Cloud with a key', async () => {
    const cloud = await play(CLOUD_ENV);
    assert.equal(cloud.analytics.status, 200);
    assert.deepEqual(await cloud.analytics.json(), { key: KEY, host: DEFAULT_POSTHOG_HOST });
    assert.equal(cloud.analytics.headers.get('Access-Control-Allow-Origin'), 'https://fruitback.com');
    assert.deepEqual(events(cloud.sent), ['account_created', 'workspace_created', 'site_added']);
    assert.deepEqual(
      cloud.sent.map((each) => each.url),
      Array(3).fill(`${DEFAULT_POSTHOG_HOST}/i/v0/e/`),
    );
  });

  it('answers /analytics 404 on the Cloud with no key', async () => {
    const { world } = await aWorld({ FRUITBACK_PUBLIC_URL: CLOUD });
    assert.equal((await callOn(world, 'GET', '/analytics', { origin: null })).status, 404);
  });

  it('sends no account id and no workspace id without the consent, and the account id with it', async () => {
    const { world, sent } = await aWorld(CLOUD_ENV);
    const alice = await signInTo(world, 'alice@acme.dev');
    const first = await workspaceIn(world, alice.token, 'Acme');
    await world.funnel.settled();
    assert.deepEqual(events(sent), ['account_created', 'workspace_created']);
    assert.equal(sent[0]?.body.properties?.provider, 'email');
    for (const each of sent) {
      const text = JSON.stringify(each.body);
      assert.equal(text.includes(alice.id), false, 'the account id left without the consent');
      assert.equal(text.includes(first), false, 'the workspace id left without the consent');
      assert.equal(text.includes('alice@acme.dev'), false);
      assert.equal(each.body.properties?.$process_person_profile, false);
    }

    const granted = await callOn(world, 'POST', '/console/me/analytics-consent', {
      token: alice.token,
      body: { consent: 'granted' },
    });
    assert.equal(granted.status, 200);
    const kept = (await granted.json()) as { analyticsConsent: unknown; analyticsConsentAt: unknown };
    assert.equal(kept.analyticsConsent, 'granted');
    assert.equal(typeof kept.analyticsConsentAt, 'string');
    const second = await workspaceIn(world, alice.token, 'Globex');
    await world.funnel.settled();
    assert.equal(sent[2]?.body.distinct_id, alice.id);
    assert.deepEqual(sent[2]?.body.properties?.$groups, { workspace: second });
    assert.equal(JSON.stringify(sent[2]?.body).includes('alice@acme.dev'), false);
  });

  // FRU-772: the console and the worker hold an answer for the same 180 days (`CONSENT_DAYS`).
  it('names nobody on an acceptance of the account older than 180 days, and names the person again on a new one', async () => {
    const { world, sent } = await aWorld(CLOUD_ENV);
    const alice = await signInTo(world, 'alice@acme.dev');
    const answer = (body: Record<string, unknown>) =>
      callOn(world, 'POST', '/console/me/analytics-consent', { token: alice.token, body });
    // An « Accept » of 181 days ago, as a browser would send it with the day of its cookie.
    const old = new Date(Date.now() - 181 * DAY).toISOString();
    assert.equal((await answer({ consent: 'granted', at: old })).status, 200);
    const first = await workspaceIn(world, alice.token, 'Acme');
    await world.funnel.settled();
    const step = sent.find((each) => each.body.event === 'workspace_created');
    assert.ok(step, 'no workspace_created was sent');
    const text = JSON.stringify(step.body);
    assert.equal(text.includes(alice.id), false, 'an acceptance of 181 days named the account');
    assert.equal(text.includes(first), false, 'an acceptance of 181 days named the workspace');
    assert.equal(step.body.properties?.$process_person_profile, false);

    // The control: an acceptance of now names the person.
    assert.equal((await answer({ consent: 'granted' })).status, 200);
    const second = await workspaceIn(world, alice.token, 'Globex');
    await world.funnel.settled();
    const named = sent.filter((each) => each.body.event === 'workspace_created');
    assert.equal(named.length, 2);
    assert.equal(named[1]?.body.distinct_id, alice.id);
    assert.deepEqual(named[1]?.body.properties?.$groups, { workspace: second });
  });

  it('keeps the answer of the person on their account alone, answers it with /console/me, and refuses another value', async () => {
    const { world } = await aWorld(CLOUD_ENV);
    const alice = await signInTo(world, 'alice@acme.dev');
    const bob = await signInTo(world, 'bob@acme.dev');
    const consentOf = async (token: string) =>
      (
        (await (await callOn(world, 'GET', '/console/me', { token })).json()) as {
          account: { analyticsConsent?: string };
        }
      ).account.analyticsConsent;
    assert.equal(await consentOf(alice.token), undefined);

    for (const body of [{ consent: 'yes' }, { consent: true }, {}]) {
      const refused = await callOn(world, 'POST', '/console/me/analytics-consent', { token: alice.token, body });
      assert.equal(refused.status, 400, JSON.stringify(body));
      assert.deepEqual(await refused.json(), { error: 'invalid-consent' });
    }
    assert.equal(
      (await callOn(world, 'POST', '/console/me/analytics-consent', { body: { consent: 'granted' } })).status,
      401,
    );
    assert.equal(
      (
        await callOn(world, 'POST', '/console/me/analytics-consent', {
          token: alice.token,
          body: { consent: 'denied' },
        })
      ).status,
      200,
    );
    assert.equal(await consentOf(alice.token), 'denied');
    assert.equal(await consentOf(bob.token), undefined, 'the answer of Alice is not the answer of Bob');
    const dateOf = async () =>
      (await rowsOf(world.database, `SELECT "analyticsConsentAt" AS at FROM "user" WHERE id = '${alice.id}'`))[0]?.at;
    assert.notEqual(await dateOf(), null, 'the date of the answer is kept');

    assert.equal(
      (await callOn(world, 'POST', '/console/me/analytics-consent', { token: alice.token, body: { consent: null } }))
        .status,
      200,
    );
    assert.equal(await consentOf(alice.token), undefined);
    assert.equal(await dateOf(), null, 'no answer, no date');
  });

  it('keeps when the person answered and answers it with /console/me, so the console keeps the newer (FRU-769)', async () => {
    const { world } = await aWorld(CLOUD_ENV);
    const alice = await signInTo(world, 'alice@acme.dev');
    const me = async () =>
      (
        (await (await callOn(world, 'GET', '/console/me', { token: alice.token })).json()) as {
          account: { analyticsConsent?: string; analyticsConsentAt?: string };
        }
      ).account;
    const answer = (body: Record<string, unknown>) =>
      callOn(world, 'POST', '/console/me/analytics-consent', { token: alice.token, body });
    assert.equal('analyticsConsentAt' in (await me()), false, 'no answer, no date');

    // A click: the answer is of now.
    const before = Date.now();
    const clicked = await answer({ consent: 'denied' });
    assert.equal(clicked.status, 200);
    const { analyticsConsentAt: now } = (await clicked.json()) as { analyticsConsentAt: string };
    assert.ok(Date.parse(now) >= before - 1_000 && Date.parse(now) <= Date.now(), now);
    const kept = await me();
    assert.equal(kept.analyticsConsent, 'denied');
    assert.equal(kept.analyticsConsentAt, now);

    // An answer the browser kept from the landing keeps its own day.
    const landing = await answer({ consent: 'granted', at: '2026-11-20T00:00:00.000Z' });
    assert.deepEqual(await landing.json(), {
      analyticsConsent: 'granted',
      analyticsConsentAt: '2026-11-20T00:00:00.000Z',
    });
    assert.equal((await me()).analyticsConsentAt, '2026-11-20T00:00:00.000Z');

    // A date to come is now: no answer is newer than the worker's clock.
    await answer({ consent: 'denied', at: '2999-01-01T00:00:00.000Z' });
    assert.ok(Date.parse((await me()).analyticsConsentAt ?? '') <= Date.now());

    for (const at of ['yesterday', '2026-11-20', 1_764_547_200_000, null, '2026-13-45T00:00:00.000Z']) {
      const refused = await answer({ consent: 'granted', at });
      assert.equal(refused.status, 400, JSON.stringify(at));
    }
    assert.equal((await me()).analyticsConsent, 'denied', 'a refused date changed the answer');

    await answer({ consent: null });
    const gone = await me();
    assert.equal('analyticsConsent' in gone || 'analyticsConsentAt' in gone, false);
  });

  it('counts the first visit of the widget and the first note of a site once, for the owner who consented', async () => {
    const { world, sent } = await aWorld(CLOUD_ENV);
    const alice = await signInTo(world, 'alice@acme.dev');
    await callOn(world, 'POST', '/console/me/analytics-consent', { token: alice.token, body: { consent: 'granted' } });
    const workspace = await workspaceIn(world, alice.token);
    const site = await aSiteOf(world, alice.token, workspace);
    await world.funnel.settled();
    sent.length = 0;

    const read = () =>
      callOn(world, 'GET', `/feedback?url=${encodeURIComponent(`${ACME}/pricing`)}&client=${site}`, { origin: ACME });
    assert.equal((await read()).status, 200);
    forgetSeen();
    assert.equal((await read()).status, 200, 'a second process reads the same page');
    for (const id of ['sd_one', 'sd_two']) {
      const posted = await callOn(world, 'POST', '/feedback', { origin: ACME, body: noteOn(site, id) });
      assert.equal(posted.status, 201, await posted.clone().text());
    }
    forgetFirstNotes();
    assert.equal(
      (await callOn(world, 'POST', '/feedback', { origin: ACME, body: noteOn(site, 'sd_three') })).status,
      201,
    );
    await world.funnel.settled();

    assert.deepEqual(events(sent), ['widget_first_seen', 'first_note']);
    for (const each of sent) {
      assert.equal(each.body.distinct_id, alice.id);
      assert.deepEqual(each.body.properties?.$groups, { workspace });
      assert.equal(JSON.stringify(each.body).includes(ACME), false, 'an address of the site left');
    }
    assert.equal(sent[0]?.body.properties?.way, 'script');
    assert.equal(sent[1]?.body.properties?.channel, 'script');
  });

  it('answers every route when PostHog is down', async () => {
    const { world, sent } = await aWorld(CLOUD_ENV, async () => {
      throw new TypeError('fetch failed');
    });
    const alice = await signInTo(world, 'alice@acme.dev');
    const workspace = await workspaceIn(world, alice.token);
    await aSiteOf(world, alice.token, workspace);
    await world.funnel.settled();
    assert.deepEqual(events(sent), ['account_created', 'workspace_created', 'site_added']);
  });

  it('deletes in PostHog an account an administrator deleted, with the personal key', async () => {
    const { world, sent } = await aWorld({ ...CLOUD_ENV, FRUITBACK_POSTHOG_PERSONAL_KEY: '12345:phx_delete_only' });
    const root = await signInTo(world, 'root@instance.dev');
    const carl = await signInTo(world, 'carl@acme.dev');
    const acme = await workspaceIn(world, root.token);
    await memberOf(world, acme, carl.id, 'member');
    await world.funnel.settled();
    sent.length = 0;

    const deleted = await callOn(world, 'POST', `${ADMIN_PATH}/users/${carl.id}/deletion`, {
      token: root.token,
      body: { email: 'carl@acme.dev' },
    });
    assert.equal(deleted.status, 200, await deleted.clone().text());
    await world.funnel.settled();
    assert.deepEqual(
      sent.map((each) => [each.url, each.body]),
      [
        [
          'https://eu.posthog.com/api/projects/12345/persons/bulk_delete/',
          { distinct_ids: [carl.id], delete_events: true },
        ],
      ],
    );
  });
});
