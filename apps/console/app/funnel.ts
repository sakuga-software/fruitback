import { type Target, analyticsTarget, consentOfBrowser, cookieDomainOf, onConsent } from './consent.ts';

/**
 * The steps of the funnel that the browser sees (FRU-756), sent to PostHog after « Accept » only.
 *
 * **No code of PostHog runs in the browser.** Decided by the orchestrator on 2026-11-30: the funnel
 * needs steps, not replays nor autocapture, so the console posts each step itself, as the worker does
 * (`apps/worker/src/analytics.ts`, FRU-755): `POST <host>/i/v0/e/` with the key of the project, one
 * event and its properties. The only host it calls is the one `GET /analytics` gives, which is the one
 * the policy of the console allows (`connect-src`).
 *
 * - **Before an answer, and after « Refuse », nothing is sent** and no identifier is written.
 * - **After « Accept »**, the browser keeps a random id in a first-party cookie, `fruitback_funnel_id`,
 *   on `.fruitback.com` so that the landing and the console share it, for 180 days. A refusal erases it.
 * - **Once signed in**, the console says once that this id is the account (`$identify`): the steps of
 *   the worker name the account of a person who consented, and PostHog links the two.
 *
 * The landing writes the same cookie (`docs/assets/consent.js`): `consent-landing.test.ts` holds the two
 * to one format.
 */

export const FUNNEL_ID_COOKIE = 'fruitback_funnel_id';

/** How long the id is kept: as long as the answer that allows it. */
const ID_DAYS = 180;

type Place = Pick<Location, 'hostname' | 'protocol'>;

/** The line that writes the id in `document.cookie`, or erases it with `undefined`. */
export function funnelIdCookie(id: string | undefined, place: Place): string {
  const domain = cookieDomainOf(place.hostname);

  return [
    `${FUNNEL_ID_COOKIE}=${id ?? ''}`,
    `Max-Age=${id === undefined ? 0 : ID_DAYS * 86_400}`,
    'Path=/',
    'SameSite=Lax',
    ...(domain === undefined ? [] : [`Domain=${domain}`]),
    ...(place.protocol === 'https:' ? ['Secure'] : []),
  ].join('; ');
}

/** The id a `document.cookie` holds, or `undefined`. A value that is not an id of ours is none. */
export function readFunnelId(cookies: string): string | undefined {
  for (const part of cookies.split(';')) {
    const [name, value = ''] = part.trim().split('=');
    if (name === FUNNEL_ID_COOKIE && /^[0-9a-f-]{36}$/.test(value)) return value;
  }

  return undefined;
}

/** The body of one step, as the worker writes it: one event, its kind, nothing that names a page. */
export function eventBody(
  target: Target,
  event: string,
  distinctId: string,
  properties: Record<string, unknown>,
  now: Date,
): Record<string, unknown> {
  return {
    api_key: target.key,
    event,
    distinct_id: distinctId,
    timestamp: now.toISOString(),
    properties: { ...properties, $lib: 'fruitback-console', $geoip_disable: true },
  };
}

type Seams = {
  target: () => Promise<Target | undefined>;
  /** Posts one step; `true` when PostHog took it. */
  send: (url: string, body: string) => Promise<boolean>;
  cookies: { read: () => string; write: (line: string) => void };
  place: () => Place;
  granted: () => boolean;
  newId: () => string;
  now: () => Date;
};

function browserSeams(): Seams {
  return {
    target: () => analyticsTarget(),
    // No cookie, and the page may close: the step still leaves.
    // No cookie, and the page may close: the step still leaves. The body of the answer is cancelled: one
    // that is not read keeps the request open in Chromium (#1028).
    send: async (url, body) => {
      const answer = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        credentials: 'omit',
        keepalive: true,
      });
      await answer.body?.cancel();

      return answer.ok;
    },
    cookies: { read: () => document.cookie, write: (line) => void (document.cookie = line) },
    place: () => window.location,
    granted: () => consentOfBrowser()?.consent === 'granted',
    newId: () => crypto.randomUUID(),
    now: () => new Date(),
  };
}

/** The funnel of this page. `seams` are for a test. */
export function createBrowserFunnel(seams: Seams = browserSeams()) {
  /** The account said to PostHog, once its `$identify` left; and the one on its way. */
  let identified: string | undefined;
  let identifying: string | undefined;
  /** Bumped by `forget`: the answer of a send that began before it is of an id that is gone (finding cc17c3 of Kentō). */
  let generation = 0;

  /** The id of this browser, made at the first step after « Accept ». */
  const idOfBrowser = (): string => {
    const kept = readFunnelId(seams.cookies.read());
    if (kept !== undefined) return kept;
    const made = seams.newId();
    seams.cookies.write(funnelIdCookie(made, seams.place()));

    return made;
  };

  /** Sends one step; `true` when it left. */
  const post = async (
    event: string,
    distinctId: () => string,
    properties: () => Record<string, unknown>,
  ): Promise<boolean> => {
    if (!seams.granted()) return false;
    const asked = generation;
    const target = await seams.target();
    // The answer may have changed while `/analytics` was asked: a « Refuse » in between erased the id
    // the body would carry, even when an « Accept » came after it (finding 9a20c3 of Kentō).
    if (target === undefined || !seams.granted() || asked !== generation) return false;
    try {
      return await seams.send(
        `${target.host}/i/v0/e/`,
        JSON.stringify(eventBody(target, event, distinctId(), properties(), seams.now())),
      );
    } catch {
      // A step that does not leave is lost, and the page goes on: nothing is kept to send again.
      return false;
    }
  };

  return {
    /** Sends a step of the browser, after « Accept » only. */
    capture(event: string, properties: Record<string, unknown> = {}): Promise<void> {
      return post(
        event,
        () => identified ?? idOfBrowser(),
        () => properties,
      ).then(() => undefined);
    },
    /** Says once, after « Accept », that the id of this browser is `account`. */
    identify(account: string): Promise<void> {
      if (identified === account || identifying === account || !seams.granted()) return Promise.resolve();
      identifying = account;
      const asked = generation;

      // Known only once `$identify` left (finding 7de365 of Kentō): a send that did not happen is tried at the next
      // `/console/me` or « Accept ».
      // The id is read, or made, when the step leaves: after the checks of `post`, never before its wait
      // (finding b51d28 of Kentō).
      return post(
        '$identify',
        () => account,
        () => ({ $anon_distinct_id: idOfBrowser() }),
      ).then((sent) => {
        if (asked !== generation) return;
        if (identifying === account) identifying = undefined;
        if (sent) identified = account;
      });
    },
    /** « Refuse », now or later: the id goes, and nothing more is sent. */
    forget(): void {
      generation += 1;
      identified = undefined;
      identifying = undefined;
      if (readFunnelId(seams.cookies.read()) !== undefined)
        seams.cookies.write(funnelIdCookie(undefined, seams.place()));
    },
  };
}

let funnel: ReturnType<typeof createBrowserFunnel> | undefined;
/** The account signed in in this tab, as the last `/console/me` said. */
let account: string | undefined;

/**
 * The funnel of this page. It forgets its id at each « Refuse », and says who the account is at an
 * « Accept » given once signed in.
 */
export function browserFunnel(): ReturnType<typeof createBrowserFunnel> {
  funnel ??= createBrowserFunnel();

  return funnel;
}

/**
 * At each answer of this page, from the moment the console loads (`api.ts` imports this module): a
 * refusal erases the id, even before any step was asked for, and an « Accept » given once signed in
 * says who the account is. An answer « Refuse » that the landing wrote erases an id left behind.
 */
if (typeof document !== 'undefined') {
  onConsent((consent) => {
    if (consent === 'denied') browserFunnel().forget();
    else if (account !== undefined) void browserFunnel().identify(account);
  });
  if (consentOfBrowser()?.consent === 'denied') browserFunnel().forget();
}

/** The account of the last `/console/me` (FRU-756): said to PostHog once, after « Accept » only. */
export function followAccount(id: string): void {
  account = id;
  void browserFunnel().identify(id);
}

/** The key of this tab that says `setup_opened` left: a sign-in by a provider comes back to the setup. */
const SETUP_OPENED = 'fruitback.setupOpened';

/** `setup_opened` (FRU-756), once per tab: `landing` when the setup came with `?site=`, `direct` otherwise. */
export function setupOpened(
  from: 'landing' | 'direct',
  tab: Pick<Storage, 'getItem' | 'setItem'> | undefined = tabStorage(),
): void {
  try {
    if (tab !== undefined && tab.getItem(SETUP_OPENED) !== null) return;
    tab?.setItem(SETUP_OPENED, '1');
  } catch {
    // A tab that keeps nothing sends the step at each opening: a count a little high, and no failure.
  }
  void browserFunnel().capture('setup_opened', { from });
}

function tabStorage(): Storage | undefined {
  try {
    return typeof sessionStorage === 'undefined' ? undefined : sessionStorage;
  } catch {
    return undefined;
  }
}

/**
 * Runs `step` now when this browser accepted, or once at its « Accept » until the returned function is
 * called: the setup sends `setup_opened` when it opens, or when its visitor accepts on it.
 */
export function onceConsented(step: () => void): () => void {
  if (consentOfBrowser()?.consent === 'granted') {
    step();

    return () => {};
  }
  let done = false;
  const stop = onConsent((consent) => {
    if (consent !== 'granted' || done) return;
    done = true;
    step();
  });

  return stop;
}
