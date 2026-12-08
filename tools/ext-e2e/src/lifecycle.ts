import type { BrowserContext, CDPSession, Page, Worker } from '@playwright/test';

/**
 * The life of the MV3 service worker during a spec: stopped, woken, and its alarms fired on demand
 * (FRU-765). Measured on Chromium 156, in `docs/decisions/dev-loop.md`:
 *
 * - `ServiceWorker.stopWorker` stops it in 12 to 14 ms, and `ServiceWorker.startWorker` starts it
 *   again in 2 or 3 ms. Both come from a session of a page of the extension. `Target.closeTarget`
 *   stops it too, but no longer once `startWorker` started it: the tool uses the pair.
 * - Playwright keeps its `Worker`: after a wake, the same object answers from the new worker. While
 *   the worker is stopped, an `evaluate` on it never answers.
 * - An alarm whose time is now fires within 3 to 8 ms on a stopped worker, which it wakes, and in
 *   about 990 ms on a running one.
 * - The load of a page of the extension starts a stopped worker by itself, within 500 ms.
 *
 * The page is `manifest.json` of the extension, opened in the background with `Target.createTarget`
 * and closed after the call: it has `chrome.alarms`, whatever pages the extension ships, and no tab
 * comes to the front. Its load wakes a stopped worker: so after `stopWorker()`, a `fireAlarm()` finds
 * the worker running again, and the alarm is not what wakes it.
 */

/** The only `chrome.*` calls of this file, from a page of the extension. */
declare const chrome: {
  alarms: {
    get(name: string): Promise<{ name: string; scheduledTime: number; periodInMinutes?: number } | undefined>;
    create(name: string, info: { when: number; periodInMinutes?: number }): Promise<void>;
  };
};

/** What the life of the worker needs of a loaded extension. */
export type Living = { context: BrowserContext; worker: Worker; id: string };

/** How long a stop, a wake or an alarm may take. */
const WITHIN = 5_000;

type Version = { versionId: string; scriptURL: string; runningStatus: string };

async function until<T>(read: () => Promise<T | undefined>, what: string): Promise<T> {
  const end = Date.now() + WITHIN;
  for (;;) {
    const found = await read();
    if (found !== undefined) return found;
    if (Date.now() > end) throw new Error(`${what}: not in ${WITHIN} ms`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function browserSession<T>(context: BrowserContext, run: (cdp: CDPSession) => Promise<T>): Promise<T> {
  const browser = context.browser();
  if (browser === null) throw new Error('this context gives no browser, so no session of the DevTools protocol');
  const cdp = await browser.newBrowserCDPSession();
  try {
    return await run(cdp);
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}

/** The service worker targets of the extension that run now. */
async function workerTargets(context: BrowserContext, id: string): Promise<number> {
  return browserSession(context, async (cdp) => {
    const { targetInfos } = await cdp.send('Target.getTargets');

    return targetInfos.filter(
      (each) => each.type === 'service_worker' && each.url.startsWith(`chrome-extension://${id}/`),
    ).length;
  });
}

/**
 * Runs `call` with a page of the extension and a session of the `ServiceWorker` domain on it, then
 * closes the page. The page opens in the background, so no tab comes to the front.
 */
async function withPageOfTheExtension<T>(
  living: Living,
  call: (page: Page, session: CDPSession, versions: () => Version[]) => Promise<T>,
): Promise<T> {
  const url = `chrome-extension://${living.id}/manifest.json?ext-e2e=${Date.now().toString(36)}`;
  await browserSession(living.context, (cdp) => cdp.send('Target.createTarget', { url, background: true }));
  const page = await until(
    async () => living.context.pages().find((each) => each.url() === url),
    `the page ${url} in the background`,
  );
  const session = await page.context().newCDPSession(page);
  const known = new Map<string, Version>();
  session.on('ServiceWorker.workerVersionUpdated', (event) => {
    for (const version of event.versions) known.set(version.versionId, version);
  });
  try {
    await session.send('ServiceWorker.enable');

    return await call(page, session, () => [...known.values()]);
  } finally {
    await session.detach().catch(() => undefined);
    await page.close();
  }
}

/** Stops the service worker: its target goes. `ext.worker` answers nothing until it wakes. */
export async function stopWorker(living: Living): Promise<void> {
  const prefix = `chrome-extension://${living.id}/`;
  await withPageOfTheExtension(living, async (_page, session, versions) => {
    const running = await until(
      async () => versions().find((each) => each.scriptURL.startsWith(prefix) && each.runningStatus === 'running'),
      'a running service worker of the extension',
    );
    await session.send('ServiceWorker.stopWorker', { versionId: running.versionId });
  });
  await until(
    async () => ((await workerTargets(living.context, living.id)) === 0 ? true : undefined),
    'the target of the stopped service worker to go',
  );
}

/**
 * Starts the service worker, as the browser does for an event: its script runs again, from the top.
 * `ext.worker` then answers from the new worker. The load of the page already starts it; the call
 * of `startWorker` says what is asked, and does not depend on that.
 */
export async function wakeWorker(living: Living): Promise<void> {
  const prefix = `chrome-extension://${living.id}/`;
  await withPageOfTheExtension(living, (_page, session) =>
    session.send('ServiceWorker.startWorker', { scopeURL: prefix }),
  );
  await until(
    async () => ((await workerTargets(living.context, living.id)) > 0 ? true : undefined),
    'the target of the woken service worker',
  );
  // Playwright keeps its `Worker` (measured); a new one, if it ever gives one, takes its place.
  living.worker = living.context.serviceWorkers().findLast((each) => each.url().startsWith(prefix)) ?? living.worker;
  await until(
    () =>
      Promise.race([
        living.worker.evaluate(() => true),
        new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 500)),
      ]),
    'an answer of the woken service worker',
  );
}

/**
 * Fires the alarm `name` now: it is created again with the time of now and its own period, from a
 * page of the extension, so `alarms.onAlarm` runs as at its time. Its next time is then one period
 * after now. Waits until the browser fired it: a one-time alarm is gone,
 * a periodic one has its next time.
 */
export async function fireAlarm(living: Living, name: string): Promise<void> {
  await withPageOfTheExtension(living, async (page) => {
    const set = await page.evaluate(async (alarm) => {
      const before = await chrome.alarms.get(alarm);
      if (before === undefined) return undefined;
      const when = Date.now();
      await chrome.alarms.create(
        alarm,
        before.periodInMinutes === undefined ? { when } : { when, periodInMinutes: before.periodInMinutes },
      );

      return when;
    }, name);
    if (set === undefined) throw new Error(`fire the alarm ${name}: the extension set no alarm of that name`);
    await until(
      () =>
        page.evaluate(
          async ({ alarm, at }) => {
            const after = await chrome.alarms.get(alarm);

            return after === undefined || after.scheduledTime > at ? true : undefined;
          },
          { alarm: name, at: set },
        ),
      `the alarm ${name} to fire`,
    );
  });
}
