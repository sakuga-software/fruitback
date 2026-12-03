import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { CONSENT_DAYS } from '@fruitback/shared';
import {
  analyticsTarget,
  oneAtATime,
  consentCookie,
  cookieDomainOf,
  followConsent,
  forgetAnalyticsTarget,
  forgetClicks,
  readConsent,
  type Sent,
  sendClick,
} from './consent.ts';

/** The answer of the console to the banner of the funnel of the Cloud (FRU-758). */

const NOW = new Date('2026-11-30T10:00:00.000Z');
const CLOUD = { hostname: 'app.fruitback.com', protocol: 'https:' };

describe('the cookie of the answer (FRU-758)', () => {
  it('holds the answer and the day, for 180 days, on .fruitback.com on the Cloud', () => {
    assert.equal(
      consentCookie('denied', NOW, CLOUD),
      `fruitback_consent=denied.2026-11-30; Max-Age=${CONSENT_DAYS * 86_400}; Path=/; SameSite=Lax; Domain=.fruitback.com; Secure`,
    );
    assert.equal(CONSENT_DAYS * 86_400, 15_552_000);
  });

  it('is shared by the landing, the setup and the console, and by no other site', () => {
    for (const host of ['fruitback.com', 'app.fruitback.com', 'www.fruitback.com']) {
      assert.equal(cookieDomainOf(host), '.fruitback.com', host);
    }
    for (const host of ['localhost', 'console.acme.dev', 'fruitback.com.acme.dev', 'notfruitback.com']) {
      assert.equal(cookieDomainOf(host), undefined, host);
    }
    assert.equal(
      consentCookie('granted', NOW, { hostname: 'localhost', protocol: 'http:' }),
      `fruitback_consent=granted.2026-11-30; Max-Age=15552000; Path=/; SameSite=Lax`,
    );
  });

  it('reads the answer among other cookies, and nothing from a value it does not know', () => {
    assert.deepEqual(readConsent('a=1; fruitback_consent=granted.2026-11-30; b=2'), {
      consent: 'granted',
      day: '2026-11-30',
    });
    assert.deepEqual(readConsent('fruitback_consent=denied.2026-01-02'), { consent: 'denied', day: '2026-01-02' });
    for (const cookies of [
      '',
      'fruitback_consent=yes.2026-11-30',
      'fruitback_consent=granted',
      'fruitback_consent=granted.30-11-2026',
      'other_fruitback_consent=granted.2026-11-30',
    ]) {
      assert.equal(readConsent(cookies), undefined, cookies);
    }
  });
});

describe('whether the console asks (FRU-758)', () => {
  it('asks when /analytics answers its target, with no cookie, once per page', async () => {
    forgetAnalyticsTarget();
    const calls: [string, RequestInit | undefined][] = [];
    const fetcher = (async (url: string, init?: RequestInit) => {
      calls.push([url, init]);

      return new Response('{"key":"phc_test","host":"https://eu.i.posthog.com"}');
    }) as typeof fetch;
    assert.deepEqual(await analyticsTarget(fetcher), { key: 'phc_test', host: 'https://eu.i.posthog.com' });
    assert.deepEqual(await analyticsTarget(fetcher), { key: 'phc_test', host: 'https://eu.i.posthog.com' });
    assert.equal(calls.length, 1);
    assert.match(calls[0]?.[0] ?? '', /\/analytics$/);
    assert.equal(calls[0]?.[1]?.credentials, 'omit');
  });

  it('cancels the body of a refusal, so that the request does not stay open in the browser', async () => {
    forgetAnalyticsTarget();
    let cancelled = false;
    const body = new ReadableStream({
      cancel() {
        cancelled = true;
      },
    });
    assert.equal(await analyticsTarget((async () => new Response(body, { status: 404 })) as typeof fetch), undefined);
    assert.equal(cancelled, true, 'the body of the 404 was left open');
  });

  it('does not ask on a 404, an error, no answer or a body it does not read', async () => {
    for (const fetcher of [
      async () => new Response('{"error":"not-found"}', { status: 404 }),
      async () => new Response('{"key":1}'),
      async () => new Response('not json'),
      async () => {
        throw new TypeError('fetch failed');
      },
    ]) {
      forgetAnalyticsTarget();
      assert.equal(await analyticsTarget(fetcher as typeof fetch), undefined);
    }
  });
});

describe('the answer written on the account (FRU-758)', () => {
  beforeEach(forgetClicks);

  it('writes a click given before /console/me answered, even over an answer of the account (#8e26a4)', () => {
    const sent: string[] = [];
    const save = async ({ consent }: Sent) => {
      sent.push(consent);

      return true;
    };
    // The person clicked « Accept » on the setup, then signed in to an account that had refused.
    sendClick('granted', false, save);
    followConsent({ analyticsConsent: 'denied' }, save, { consent: 'granted', day: '2026-11-30' });
    // Written once: the next /console/me finds the account as the click left it.
    followConsent({ analyticsConsent: 'granted' }, save, { consent: 'granted', day: '2026-11-30' });
    // A click that matches the account writes nothing.
    sendClick('denied', false, save);
    followConsent({ analyticsConsent: 'denied' }, save, { consent: 'denied', day: '2026-11-30' });
    assert.deepEqual(sent, ['granted']);
  });

  it('keeps a click pending while its write is on its way, so a /console/me in between sends it again (#a3c77e)', async () => {
    const sent: string[] = [];
    let answer = (_saved: boolean) => {};
    const save = ({ consent }: Sent) => {
      sent.push(consent);

      return new Promise<boolean>((resolve) => {
        answer = resolve;
      });
    };
    sendClick('denied', false, save);
    followConsent({ analyticsConsent: 'granted' }, save, { consent: 'denied', day: '2026-11-30' });
    // A second /console/me while the first write is on its way: the click, not the cookie branch.
    followConsent({ analyticsConsent: 'granted' }, save, { consent: 'denied', day: '2026-11-30' });
    answer(false);
    await new Promise((resolve) => setImmediate(resolve));
    followConsent({ analyticsConsent: 'granted' }, save, { consent: 'denied', day: '2026-11-30' });
    answer(true);
    await new Promise((resolve) => setImmediate(resolve));
    // Once written, nothing more is sent.
    followConsent({ analyticsConsent: 'denied' }, save, { consent: 'denied', day: '2026-11-30' });
    followConsent({ analyticsConsent: 'denied' }, save, { consent: 'denied', day: '2026-11-30' });
    assert.deepEqual(sent, ['denied', 'denied', 'denied']);
  });

  it('keeps a click whose write failed for the next /console/me (#4f6c4b)', async () => {
    const sent: string[] = [];
    let up = false;
    const save = async ({ consent }: Sent) => {
      sent.push(consent);

      return up;
    };
    sendClick('granted', false, save);
    followConsent({ analyticsConsent: 'denied' }, save, { consent: 'granted', day: '2026-11-30' });
    await new Promise((resolve) => setImmediate(resolve));
    up = true;
    followConsent({ analyticsConsent: 'denied' }, save, { consent: 'granted', day: '2026-11-30' });
    await new Promise((resolve) => setImmediate(resolve));
    followConsent({ analyticsConsent: 'granted' }, save, { consent: 'granted', day: '2026-11-30' });
    assert.deepEqual(sent, ['granted', 'granted']);
  });

  it('lets a newer click of a signed-in person replace a pending click whose write failed (#7c8ad3)', async () => {
    const sent: string[] = [];
    let up = false;
    const save = async ({ consent }: Sent) => {
      sent.push(consent);

      return up;
    };
    // « Accept » before /console/me answered, and its write fails.
    sendClick('granted', false, save);
    followConsent({ analyticsConsent: 'denied' }, save, { consent: 'granted', day: '2026-11-30' });
    await new Promise((resolve) => setImmediate(resolve));
    // Signed in now, the person opens the banner again and refuses.
    up = true;
    sendClick('denied', true, save);
    await new Promise((resolve) => setImmediate(resolve));
    // The next /console/me finds the refusal: the older « Accept » is not sent again.
    followConsent({ analyticsConsent: 'denied' }, save, { consent: 'denied', day: '2026-11-30' });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(sent, ['granted', 'denied']);
  });

  it('keeps a click of a signed-in person whose write failed for the next /console/me', async () => {
    const sent: string[] = [];
    let up = false;
    const save = async ({ consent }: Sent) => {
      sent.push(consent);

      return up;
    };
    sendClick('denied', true, save);
    await new Promise((resolve) => setImmediate(resolve));
    up = true;
    followConsent({ analyticsConsent: 'granted' }, save, { consent: 'denied', day: '2026-11-30' });
    await new Promise((resolve) => setImmediate(resolve));
    followConsent({ analyticsConsent: 'denied' }, save, { consent: 'denied', day: '2026-11-30' });
    assert.deepEqual(sent, ['denied', 'denied']);
  });

  it('writes one answer at a time, in the order asked, so the newer one is kept (#b382b6)', async () => {
    const started: string[] = [];
    const done: string[] = [];
    const answers: Array<() => void> = [];
    const save = oneAtATime(async (consent: string) => {
      started.push(consent);
      await new Promise<void>((resolve) => answers.push(resolve));
      done.push(consent);

      return true;
    });
    // `followConsent` sends the older cookie, then a click sends the newer answer before it is done.
    const older = save('granted');
    const newer = save('denied');
    await Promise.resolve();
    assert.deepEqual(started, ['granted'], 'the click left before the write of the cookie was done');
    answers.shift()?.();
    await older;
    await new Promise((resolve) => setImmediate(resolve));
    answers.shift()?.();
    assert.equal(await newer, true);
    assert.deepEqual(done, ['granted', 'denied']);
    // A save that fails does not stop the next one.
    const failing = oneAtATime(async (consent: string) => {
      if (consent === 'granted') throw new Error('down');

      return true;
    });
    assert.equal(await failing('granted'), false);
    assert.equal(await failing('denied'), true);
  });

  it('sends the answer of this browser to an account that holds none, with its day', () => {
    const { sent, kept, save, keep } = recorder();
    followConsent({}, save, { consent: 'granted', day: '2026-11-20' }, keep, NOW);
    followConsent({}, save, undefined, keep, NOW);
    assert.deepEqual(sent, [{ consent: 'granted', at: '2026-11-20T00:00:00.000Z' }]);
    assert.deepEqual(kept, []);
  });
});

describe('the more recent answer, of the account or of this browser (FRU-769)', () => {
  beforeEach(forgetClicks);
  const at = (iso: string) => ({ analyticsConsentAt: iso });
  /** The cookie a click of `NOW` wrote. */
  const CLICKED = { consent: 'denied', day: '2026-11-30' } as const;

  it('keeps a newer refusal of the account over an older « Accept » of this browser (#8975de)', () => {
    const { sent, kept, save, keep } = recorder();
    // Accepted on the landing on the 20th; refused in another browser on the 28th.
    followConsent(
      { analyticsConsent: 'denied', ...at('2026-11-28T09:15:00.000Z') },
      save,
      { consent: 'granted', day: '2026-11-20' },
      keep,
      NOW,
    );
    assert.deepEqual(sent, [], 'the older answer of the browser was written over the account');
    assert.deepEqual(kept, [{ consent: 'denied', given: '2026-11-28T09:15:00.000Z' }]);
  });

  it('sends a newer answer of this browser to the account, with its day', () => {
    const { sent, kept, save, keep } = recorder();
    followConsent(
      { analyticsConsent: 'denied', ...at('2026-11-20T09:15:00.000Z') },
      save,
      { consent: 'granted', day: '2026-11-28' },
      keep,
      NOW,
    );
    assert.deepEqual(sent, [{ consent: 'granted', at: '2026-11-28T00:00:00.000Z' }]);
    assert.deepEqual(kept, []);
  });

  it('keeps the answer of the account on the same day, or when it holds no date', () => {
    const { sent, kept, save, keep } = recorder();
    followConsent(
      { analyticsConsent: 'denied', ...at('2026-11-28T09:15:00.000Z') },
      save,
      { consent: 'granted', day: '2026-11-28' },
      keep,
      NOW,
    );
    followConsent({ analyticsConsent: 'denied' }, save, { consent: 'granted', day: '2026-11-29' }, keep, NOW);
    assert.deepEqual(sent, []);
    assert.deepEqual(kept, [
      { consent: 'denied', given: '2026-11-28T09:15:00.000Z' },
      { consent: 'denied', given: NOW.toISOString() },
    ]);
  });

  it('writes the answer of the account in a browser that holds none, and its day in one that holds an older one', () => {
    const { sent, kept, save, keep } = recorder();
    followConsent({ analyticsConsent: 'granted', ...at('2026-11-28T09:15:00.000Z') }, save, undefined, keep, NOW);
    followConsent(
      { analyticsConsent: 'granted', ...at('2026-11-28T09:15:00.000Z') },
      save,
      { consent: 'granted', day: '2026-11-02' },
      keep,
      NOW,
    );
    assert.deepEqual(sent, []);
    assert.deepEqual(kept, [
      { consent: 'granted', given: '2026-11-28T09:15:00.000Z' },
      { consent: 'granted', given: '2026-11-28T09:15:00.000Z' },
    ]);
  });

  it('writes nothing once the two agree', () => {
    const { sent, kept, save, keep } = recorder();
    followConsent(
      { analyticsConsent: 'denied', ...at('2026-11-28T09:15:00.000Z') },
      save,
      { consent: 'denied', day: '2026-11-28' },
      keep,
      NOW,
    );
    followConsent({ analyticsConsent: 'denied' }, save, { consent: 'denied', day: '2026-11-02' }, keep, NOW);
    assert.deepEqual(sent, []);
    assert.deepEqual(kept, []);
  });

  it('counts an answer of the account older than 180 days as none, as its cookie would be', () => {
    const { sent, kept, save, keep } = recorder();
    const old = { analyticsConsent: 'granted', ...at('2026-05-01T00:00:00.000Z') };
    followConsent(old, save, undefined, keep, NOW);
    followConsent(old, save, { consent: 'denied', day: '2026-04-30' }, keep, NOW);
    assert.deepEqual(kept, []);
    assert.deepEqual(sent, [{ consent: 'denied', at: '2026-04-30T00:00:00.000Z' }]);
  });

  it('writes a cookie of the account with what is left of its 180 days', () => {
    assert.equal(
      consentCookie('denied', new Date('2026-11-28T10:00:00.000Z'), CLOUD, NOW),
      `fruitback_consent=denied.2026-11-28; Max-Age=${(CONSENT_DAYS - 2) * 86_400}; Path=/; SameSite=Lax; Domain=.fruitback.com; Secure`,
    );
    assert.match(consentCookie('denied', new Date('2026-01-01T00:00:00.000Z'), CLOUD, NOW), /Max-Age=0;/);
    assert.match(consentCookie('denied', new Date('2026-12-02T00:00:00.000Z'), CLOUD, NOW), /Max-Age=15552000;/);
  });

  it('keeps a click of this page over a /console/me read before its write, and not over a later answer', () => {
    const { sent, kept, save, keep } = recorder();
    sendClick('denied', true, save, NOW);
    // Read before the refusal reached the worker: the account still holds an « Accept » of the morning.
    followConsent({ analyticsConsent: 'granted', ...at('2026-11-30T08:00:00.000Z') }, save, CLICKED, keep, NOW);
    assert.deepEqual(kept, [], 'a stale /console/me undid the click');
    // The account holds the click: nothing more.
    followConsent({ analyticsConsent: 'denied', ...at(NOW.toISOString()) }, save, CLICKED, keep, NOW);
    // An « Accept » given later in another browser wins.
    followConsent({ analyticsConsent: 'granted', ...at('2026-11-30T10:05:00.000Z') }, save, CLICKED, keep, NOW);
    assert.deepEqual(
      sent.map(({ consent }) => consent),
      ['denied', 'denied'],
    );
    assert.deepEqual(kept, [{ consent: 'granted', given: '2026-11-30T10:05:00.000Z' }]);
  });

  it('ends a click once the account holds an answer of its instant or later, which then decides by day (#2f760e)', () => {
    const { sent, kept, save, keep } = recorder();
    sendClick('denied', true, save, NOW);
    // The account holds the click itself: nothing to send, and the click is no longer pending.
    followConsent({ analyticsConsent: 'denied', ...at(NOW.toISOString()) }, save, CLICKED, keep, NOW);
    // Another browser answers at the same instant: on a tie, the account wins.
    followConsent({ analyticsConsent: 'granted', ...at(NOW.toISOString()) }, save, CLICKED, keep, NOW);
    assert.deepEqual(
      sent.map(({ consent }) => consent),
      ['denied'],
    );
    assert.deepEqual(kept, [{ consent: 'granted', given: NOW.toISOString() }]);
  });

  it('sends a click with the instant it was given', async () => {
    const { sent, save } = recorder();
    sendClick('denied', true, save, NOW);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(sent, [{ consent: 'denied', at: NOW.toISOString() }]);
  });
});

/** A `save` and a `keep` that write down what they are asked. */
function recorder() {
  const sent: Sent[] = [];
  const kept: { consent: string; given: string }[] = [];

  return {
    sent,
    kept,
    save: async (answer: Sent) => {
      sent.push(answer);

      return true;
    },
    keep: (consent: string, given: Date) => void kept.push({ consent, given: given.toISOString() }),
  };
}
