import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FUNNEL_ID_COOKIE, createBrowserFunnel, eventBody, funnelIdCookie, readFunnelId } from './funnel.ts';

/** The steps of the browser (FRU-756), against a PostHog of this file: nothing leaves the machine. */

const TARGET = { key: 'phc_test_key_of_no_project', host: 'https://posthog.test' };
const NOW = new Date('2026-11-30T12:00:00.000Z');
const ID = '0b6f8c1e-2d3a-4b5c-8d9e-0f1a2b3c4d5e';
const CLOUD = { hostname: 'app.fruitback.com', protocol: 'https:' };

/** A page whose consent a case sets, with its cookies and every request it sent. */
function aPage(consent: 'granted' | 'denied' | undefined) {
  const state = {
    consent,
    cookies: [] as string[],
    sent: [] as { url: string; body: Record<string, unknown> }[],
    /** What `GET /analytics` answers: the target, or nothing. */
    target: TARGET as typeof TARGET | undefined,
    /** Whether PostHog takes a step. */
    up: true,
    /** Set by a case: PostHog answers when the case says so. */
    hold: undefined as Promise<void> | undefined,
    /** Set by a case: `GET /analytics` answers when the case says so. */
    asking: undefined as Promise<void> | undefined,
  };
  const jar = new Map<string, string>();
  const funnel = createBrowserFunnel({
    target: async () => {
      await state.asking;

      return state.target;
    },
    send: async (url, body) => {
      await state.hold;
      if (!state.up) return false;
      state.sent.push({ url, body: JSON.parse(body) as Record<string, unknown> });

      return true;
    },
    cookies: {
      read: () => [...jar].map(([name, value]) => `${name}=${value}`).join('; '),
      write: (line) => {
        state.cookies.push(line);
        const [pair = '', ...attributes] = line.split('; ');
        const [name = '', value = ''] = pair.split('=');
        if (attributes.includes('Max-Age=0')) jar.delete(name);
        else jar.set(name, value);
      },
    },
    place: () => CLOUD,
    granted: () => state.consent === 'granted',
    newId: () => ID,
    now: () => NOW,
  });

  return { funnel, state, jar };
}

describe('the steps of the browser (FRU-756)', () => {
  it('sends nothing and writes no id before an answer, nor after « Refuse »', async () => {
    for (const consent of [undefined, 'denied'] as const) {
      const { funnel, state } = aPage(consent);
      await funnel.capture('setup_opened', { from: 'landing' });
      await funnel.identify('acc_alice');
      assert.deepEqual(state.sent, [], `a step left with the answer ${consent}`);
      assert.deepEqual(state.cookies, [], `a cookie was written with the answer ${consent}`);
    }
  });

  it('after « Accept », sends the step as the worker does, with an id kept in a first-party cookie', async () => {
    const { funnel, state, jar } = aPage('granted');
    await funnel.capture('setup_opened', { from: 'direct' });
    assert.deepEqual(state.sent, [
      {
        url: 'https://posthog.test/i/v0/e/',
        body: {
          api_key: TARGET.key,
          event: 'setup_opened',
          distinct_id: ID,
          timestamp: '2026-11-30T12:00:00.000Z',
          properties: { from: 'direct', $lib: 'fruitback-console', $geoip_disable: true },
        },
      },
    ]);
    assert.equal(jar.get(FUNNEL_ID_COOKIE), ID);
    assert.equal(
      state.cookies[0],
      `${FUNNEL_ID_COOKIE}=${ID}; Max-Age=15552000; Path=/; SameSite=Lax; Domain=.fruitback.com; Secure`,
    );
  });

  it('says once who the account is, then names it in each step', async () => {
    const { funnel, state } = aPage('granted');
    await funnel.identify('acc_alice');
    await funnel.identify('acc_alice');
    await funnel.capture('setup_opened', { from: 'direct' });
    assert.deepEqual(
      state.sent.map(({ body }) => [
        body.event,
        body.distinct_id,
        (body.properties as Record<string, unknown>).$anon_distinct_id,
      ]),
      [
        ['$identify', 'acc_alice', ID],
        ['setup_opened', 'acc_alice', undefined],
      ],
    );
  });

  it('says who the account is again when the first $identify did not leave (#7de365)', async () => {
    const { funnel, state } = aPage('granted');
    state.target = undefined;
    await funnel.identify('acc_alice');
    state.target = TARGET;
    state.up = false;
    await funnel.identify('acc_alice');
    assert.equal(state.sent.length, 0, 'a step left while /analytics or PostHog did not answer');
    state.up = true;
    await funnel.identify('acc_alice');
    await funnel.identify('acc_alice');
    assert.deepEqual(
      state.sent.map(({ body }) => [body.event, body.distinct_id]),
      [['$identify', 'acc_alice']],
    );
  });

  it('says who the account is with the new id after « Refuse » then « Accept » during a send (#cc17c3)', async () => {
    const { funnel, state, jar } = aPage('granted');
    let answer = () => {};
    state.hold = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const first = funnel.identify('acc_alice');
    await new Promise((resolve) => setImmediate(resolve));
    // « Refuse », then « Accept », while PostHog has not answered the first $identify.
    state.consent = 'denied';
    funnel.forget();
    state.consent = 'granted';
    answer();
    await first;
    state.hold = undefined;
    jar.set(FUNNEL_ID_COOKIE, '1f2e3d4c-5b6a-4978-8695-a4b3c2d1e0f9');
    await funnel.identify('acc_alice');
    assert.deepEqual(
      state.sent.map(({ body }) => [body.event, (body.properties as Record<string, unknown>).$anon_distinct_id]),
      [
        ['$identify', ID],
        ['$identify', '1f2e3d4c-5b6a-4978-8695-a4b3c2d1e0f9'],
      ],
    );
  });

  it('sends no $identify with the id « Refuse » erased while /analytics was asked (#9a20c3)', async () => {
    const { funnel, state, jar } = aPage('granted');
    let answer = () => {};
    state.asking = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const first = funnel.identify('acc_alice');
    // « Refuse », then « Accept », while the console waits for /analytics.
    state.consent = 'denied';
    funnel.forget();
    state.consent = 'granted';
    answer();
    await first;
    state.asking = undefined;
    assert.equal(state.sent.length, 0, 'a $identify left with the id that « Refuse » erased');
    jar.set(FUNNEL_ID_COOKIE, '1f2e3d4c-5b6a-4978-8695-a4b3c2d1e0f9');
    await funnel.identify('acc_alice');
    assert.deepEqual(
      state.sent.map(({ body }) => (body.properties as Record<string, unknown>).$anon_distinct_id),
      ['1f2e3d4c-5b6a-4978-8695-a4b3c2d1e0f9'],
    );
  });

  it('makes no id for a $identify that a « Refuse » stopped during the wait for /analytics (#b51d28)', async () => {
    const { funnel, state, jar } = aPage('granted');
    let answer = () => {};
    state.asking = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const first = funnel.identify('acc_alice');
    state.consent = 'denied';
    funnel.forget();
    answer();
    await first;
    assert.equal(jar.has(FUNNEL_ID_COOKIE), false, 'an id was written for a step that did not leave');
    assert.deepEqual(state.cookies, []);
  });

  it('forgets the id at « Refuse », and sends nothing after it', async () => {
    const { funnel, state, jar } = aPage('granted');
    await funnel.capture('setup_opened', { from: 'direct' });
    state.consent = 'denied';
    funnel.forget();
    assert.equal(jar.has(FUNNEL_ID_COOKIE), false);
    assert.match(state.cookies.at(-1) ?? '', /^fruitback_funnel_id=; Max-Age=0;/);
    await funnel.capture('setup_opened', { from: 'direct' });
    await funnel.identify('acc_alice');
    assert.equal(state.sent.length, 1);
  });

  it('reads only an id of its own, and builds the body of the worker', () => {
    assert.equal(readFunnelId(`a=1; ${FUNNEL_ID_COOKIE}=${ID}`), ID);
    assert.equal(readFunnelId(`${FUNNEL_ID_COOKIE}=<script>`), undefined);
    assert.equal(readFunnelId(''), undefined);
    assert.equal(
      funnelIdCookie(undefined, { hostname: 'localhost', protocol: 'http:' }),
      `${FUNNEL_ID_COOKIE}=; Max-Age=0; Path=/; SameSite=Lax`,
    );
    assert.deepEqual(Object.keys(eventBody(TARGET, 'x', ID, {}, NOW)), [
      'api_key',
      'event',
      'distinct_id',
      'timestamp',
      'properties',
    ]);
  });
});
