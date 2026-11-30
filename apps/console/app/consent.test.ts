import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CONSENT_DAYS,
  analyticsTarget,
  oneAtATime,
  consentCookie,
  cookieDomainOf,
  followConsent,
  forgetAnalyticsTarget,
  readConsent,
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
  it('writes a click given before /console/me answered, even over an answer of the account (#8e26a4)', () => {
    const sent: string[] = [];
    const save = async (consent: string) => {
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
    const save = (consent: string) => {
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
    const save = async (consent: string) => {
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
    const save = async (consent: string) => {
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
    const save = async (consent: string) => {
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

  it('sends the answer of this browser to an account that holds none, and never over an answer of the account', () => {
    const sent: string[] = [];
    const save = async (consent: string) => {
      sent.push(consent);

      return true;
    };
    const granted = { consent: 'granted', day: '2026-11-30' } as const;
    followConsent({}, save, granted);
    followConsent({ analyticsConsent: 'denied' }, save, granted);
    followConsent({ analyticsConsent: 'granted' }, save, granted);
    followConsent({ analyticsConsent: 'granted' }, save, undefined);
    // A refusal given in another browser is newer than this cookie: it stays (#e91c8d).
    assert.deepEqual(sent, ['granted']);
  });
});
