import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Browser, BrowserContext, Page, Worker } from '@playwright/test';
import { serveSite, writeProbe } from '../tools/ext-e2e/spikes/probe.ts';
import { test as base, expect, launch } from '../tools/ext-e2e/src/index.ts';

/**
 * The tests of the e2e tool of the extensions (FRU-762, FRU-763), one per surface: the popup, the
 * side panel, the options page, the storage and the badge. Each one fails when the tool hands over something else than the
 * real surface.
 *
 * They drive the probe of the spikes (`tools/ext-e2e/spikes/probe.ts`), a small extension that
 * knows nothing of Fruitback, and its page on a free port. They are in this folder so the parts of
 * the E2E suite run them: they need none of its servers.
 */

/** What `probe()` answers in a page of the probe. */
type Seen = { page: string; activeTabUrl: string | null; asked: string | null };
/** What `probe()` answers in its service worker. */
type Background = {
  /** The name of this run of the script of the worker. */
  instance: string;
  opened: string[];
  /** The changes of host access the worker received: `added <origins>`, `removed <origins>`. */
  access: string[];
  /** How many times a tab came to the front. */
  activated: number;
  storage: Record<string, unknown>;
  session: Record<string, unknown>;
};

const test = base.extend<{ site: (address?: string) => Promise<Page> }, { probe: string; origin: string }>({
  probe: [
    // oxlint-disable-next-line no-empty-pattern -- Playwright reads the fixtures a fixture needs from this pattern.
    async ({}, use) => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ext-e2e-probe-'));
      // Not `options.html`: a tool that guessed the path would open a page that does not exist.
      await use(writeProbe(path.join(root, 'probe'), { browser: 'chromium', optionsPage: 'settings.html' }));
      fs.rmSync(root, { recursive: true, force: true });
    },
    { scope: 'worker' },
  ],
  origin: [
    // oxlint-disable-next-line no-empty-pattern -- Playwright reads the fixtures a fixture needs from this pattern.
    async ({}, use) => {
      const served = await serveSite(0);
      await use(served.origin);
      await served.stop();
    },
    { scope: 'worker' },
  ],
  extPath: async ({ probe }, use) => use(probe),
  site: async ({ ext, origin }, use) => {
    await use(async (address = '/') => {
      const page = await ext.context.newPage();
      await page.goto(new URL(address, origin).href);

      return page;
    });
  },
});

const background = (worker: { evaluate<T>(run: () => Promise<T>): Promise<T> }) =>
  worker.evaluate(() => (globalThis as unknown as { probe(): Promise<Background> }).probe());

test('the popup is the real one, with activeTab, and the tab is the fallback the spec can tell', async ({
  ext,
  site,
}) => {
  const page = await site();

  const real = await ext.popup({ on: page });
  expect(real.kind).toBe('action');
  // The copy holds no host of the site: only the click on the icon lets the popup read its address.
  expect(await real.page.evaluate(() => (globalThis as unknown as { probe(): Promise<Seen> }).probe())).toEqual({
    page: '/popup.html',
    activeTabUrl: page.url(),
    asked: null,
  });
  // Playwright's own context does not list it: it came through the second connection.
  expect(ext.context.pages().map((each) => each.url())).not.toContain(real.page.url());
  await real.page.close();

  // The control: the same page in a tab has no `activeTab`, and the spec reads which one it got. On
  // another tab: the grant of the click stays with its tab until it navigates (measured).
  const inTab = await ext.popup({ on: await site('/?another=tab'), via: 'tab' });
  expect(inTab.kind).toBe('tab');
  await expect
    .poll(() => inTab.page.evaluate(() => (globalThis as unknown as { probe(): Promise<Seen> }).probe()))
    .toEqual({ page: '/popup.html', activeTabUrl: null, asked: null });
  await expect.poll(async () => (await background(ext.worker)).opened).toEqual(['/popup.html', '/popup.html']);
});

/** The `chrome.*` calls of these tests, from the service worker or a page of the probe. */
type Chrome = {
  runtime: { getContexts(filter: { contextTypes: string[] }): Promise<{ documentUrl?: string }[]> };
  tabs: { getCurrent(): Promise<object | undefined> };
  sidePanel: { getPanelBehavior(): Promise<{ openPanelOnActionClick?: boolean }> };
  action: { openPopup(): Promise<void> };
};
/** The pages that the browser counts as `type` (`SIDE_PANEL`, `POPUP`, `TAB`). */
const contexts = (worker: { evaluate<T, A>(run: (arg: A) => Promise<T>, arg: A): Promise<T> }, type: string) =>
  worker.evaluate(
    async (contextType) =>
      (
        await (globalThis as unknown as { chrome: Chrome }).chrome.runtime.getContexts({ contextTypes: [contextType] })
      ).map((each) => each.documentUrl),
    type,
  );

/** `no tab` in the side panel and in the popup; a page in a tab gets its `Tab` from `getCurrent`. */
const tabOfThePage = (page: Page) =>
  page.evaluate(async () =>
    (await (globalThis as unknown as { chrome: Chrome }).chrome.tabs.getCurrent()) === undefined ? 'no tab' : 'a tab',
  );

test('the side panel is the real one, as a Page, and the popup it opens too', async ({ ext, site }) => {
  const page = await site();
  // The control: the same pages in tabs, which the tool must not take for the surfaces.
  const inTabs = [`chrome-extension://${ext.id}/panel.html`, `chrome-extension://${ext.id}/popup.html`];
  for (const url of inTabs) await (await ext.context.newPage()).goto(url);
  await page.bringToFront();

  const panel = await ext.sidePanel({ on: page, open: true });
  expect(panel.url()).toBe(`chrome-extension://${ext.id}/panel.html`);
  // The browser counts it as the side panel, and as no tab.
  expect(await contexts(ext.worker, 'SIDE_PANEL')).toEqual([panel.url()]);
  expect((await contexts(ext.worker, 'TAB')).toSorted()).toEqual(inTabs.toSorted());
  expect(await tabOfThePage(panel)).toBe('no tab');
  expect(ext.context.pages()).not.toContain(panel);
  // A `Page` to drive: a locator, and the script of the panel.
  await expect(panel.getByRole('heading', { name: 'Probe panel' })).toBeVisible();
  expect(await panel.evaluate(() => (globalThis as unknown as { probe(): Promise<Seen> }).probe())).toMatchObject({
    page: '/panel.html',
  });
  // The click on the icon opens the popup again: the tool put back the behavior it read.
  expect(
    await ext.worker.evaluate(() => (globalThis as unknown as { chrome: Chrome }).chrome.sidePanel.getPanelBehavior()),
  ).toEqual({ openPanelOnActionClick: false });

  // Asked again, with no `open`: the same panel, as the spec left it.
  await panel.evaluate(() => Object.assign(globalThis, { left: 'by the spec' }));
  const again = await ext.sidePanel({ on: page });
  expect(await again.evaluate(() => (globalThis as unknown as { left?: string }).left)).toBe('by the spec');

  // The popup that the extension opens itself (`action.openPopup`), taken as it is.
  await panel.evaluate(() => (globalThis as unknown as { chrome: Chrome }).chrome.action.openPopup());
  const opened = await ext.popup({ on: page, via: 'opened' });
  expect(opened.kind).toBe('opened');
  expect(opened.page.url()).toBe(`chrome-extension://${ext.id}/popup.html`);
  expect(await contexts(ext.worker, 'POPUP')).toEqual([opened.page.url()]);
  expect(await tabOfThePage(opened.page)).toBe('no tab');
  await expect(opened.page.getByRole('heading', { name: 'Probe popup' })).toBeVisible();
});

test('the options page is the one of the manifest, a page of the extension', async ({ ext }) => {
  const options = await ext.options();

  expect(options.url()).toBe(`chrome-extension://${ext.id}/settings.html`);
  await expect(options.getByRole('heading', { name: 'Probe options' })).toBeVisible();
  // The page runs as the extension: its script reached the service worker.
  await expect.poll(async () => (await background(ext.worker)).opened).toEqual(['/settings.html']);
});

test('the storage is the one the extension reads and writes, area by area', async ({ ext }) => {
  // Written by the code of the extension, read by the tool.
  await expect.poll(() => ext.storage.local.get()).toEqual({ installedAt: 'install' });
  await expect.poll(() => ext.storage.session.get()).toEqual({ startedAt: 'start' });

  // Written by the tool, read by the code of the extension, each in its own area.
  await ext.storage.local.set({ note: { text: 'from the spec', count: 2 } });
  await ext.storage.session.set({ token: 'only for this session' });
  expect(await background(ext.worker)).toMatchObject({
    storage: { installedAt: 'install', note: { text: 'from the spec', count: 2 } },
    session: { startedAt: 'start', token: 'only for this session' },
  });
  expect(await ext.storage.local.get(['note'])).toEqual({ note: { text: 'from the spec', count: 2 } });

  await ext.storage.local.clear();
  const cleared = await background(ext.worker);
  expect(cleared.storage).toEqual({});
  expect(cleared.session).toEqual({ startedAt: 'start', token: 'only for this session' });
});

test.describe('the badge', () => {
  test.use({ extHosts: ['http://localhost/*'] });

  test('is the text of the tab, or the text of every tab when the tab has none', async ({ ext, site, origin }) => {
    const marked = await site('/?marked');
    const plain = await site('/');
    // The text of one tab, set by the extension once the tab has loaded: a navigation clears it.
    await ext.worker.evaluate(
      ({ url, text }) => (globalThis as unknown as { mark(u: string, t: string): Promise<void> }).mark(url, text),
      { url: marked.url(), text: '7' },
    );

    expect(await ext.badge({ on: marked })).toBe('7');
    expect(await ext.badge({ on: plain })).toBe('all');

    // The control: a tab whose address the copy cannot read is refused, not read as another tab.
    const unread = await ext.context.newPage();
    await unread.goto(origin.replace('localhost', '127.0.0.1'));
    await expect(ext.badge({ on: unread })).rejects.toThrow('the copy must hold the host of the site');
  });

  test.describe('of an extension slow to start', () => {
    // FRU-778: its script keeps the worker busy before it adds its listeners. A worker handed over
    // before its script ran misses the events of the first page, and the badge stays `all`.
    test.use({
      extPath: async ({ probe }, use, testInfo) => {
        const copy = testInfo.outputPath('slow-probe');
        fs.cpSync(probe, copy, { recursive: true });
        const script = path.join(copy, 'background.js');
        const busy = 'const busyUntil = Date.now() + 500; while (Date.now() < busyUntil);\n';
        fs.writeFileSync(script, busy + fs.readFileSync(script, 'utf8'));
        await use(copy);
      },
    });

    test('is set on the first page of the spec: the worker comes once its script ran', async ({ ext, site }) => {
      const marked = await site('/?badge=7');

      await expect.poll(() => ext.badge({ on: marked })).toBe('7');
    });
  });
});

test.describe('the access to a site', () => {
  /** The site of the tests, on any port, and a second host the copy declares. */
  const SITE = 'http://localhost/*';
  const OTHER = 'http://127.0.0.1/*';
  test.use({ extHosts: [SITE, OTHER] });

  /** What the worker holds now, host by host, through the browser's own answer. */
  const held = (ext: { worker: Worker }) =>
    ext.worker.evaluate(
      async (hosts) => {
        const { contains } = (
          globalThis as unknown as { chrome: { permissions: { contains(p: object): Promise<boolean> } } }
        ).chrome.permissions;

        return Object.fromEntries(
          await Promise.all(hosts.map(async (host) => [host, await contains({ origins: [host] })])),
        );
      },
      [SITE, OTHER],
    );
  /** Whether the worker reads the address of the tab of `page`: only a host it holds shows it. */
  const reads = (ext: { worker: Worker }, page: Page) =>
    ext.worker.evaluate(async (url) => {
      const { tabs } = (
        globalThis as unknown as { chrome: { tabs: { query(f: object): Promise<{ url?: string }[]> } } }
      ).chrome;

      return (await tabs.query({})).some((tab) => tab.url === url);
    }, page.url());
  /** The address of the active tab, as the worker reads it. */
  const activeTab = (ext: { worker: Worker }) =>
    ext.worker.evaluate(async () => {
      const { tabs } = (
        globalThis as unknown as { chrome: { tabs: { query(f: object): Promise<{ url?: string }[]> } } }
      ).chrome;

      return (await tabs.query({ active: true, lastFocusedWindow: true }))[0]?.url;
    });

  test('withdrawn, then given back: the extension loses the site, receives each change, and gets it again', async ({
    ext,
    site,
  }) => {
    const page = await site('/?withdrawn');
    const activated = (await background(ext.worker)).activated;
    // The control: the copy holds the site, so the worker reads its tab.
    expect(await held(ext)).toEqual({ [SITE]: true, [OTHER]: true });
    expect(await reads(ext, page)).toBe(true);

    await ext.revoke([SITE]);
    expect(await held(ext)).toEqual({ [SITE]: false, [OTHER]: true });
    // Withdrawn for real: the worker no longer reads the address of the tab.
    expect(await reads(ext, page)).toBe(false);

    await ext.grant([SITE]);
    expect(await held(ext)).toEqual({ [SITE]: true, [OTHER]: true });
    expect(await reads(ext, page)).toBe(true);
    expect((await background(ext.worker)).access).toEqual([`removed ${SITE}`, `added ${SITE}`]);
    // The page of `chrome://extensions` opened behind the site, and is gone: no tab came to the front.
    expect((await background(ext.worker)).activated).toBe(activated);
    expect(await activeTab(ext)).toBe(page.url());
    expect(ext.context.pages().map((each) => each.url())).not.toContainEqual(expect.stringMatching(/^chrome:/));
  });

  test.describe('refused at launch', () => {
    test.use({ extRefuseHosts: true });

    test('every host is withheld, and a grant gives back the one it names', async ({ ext, site }) => {
      const page = await site();
      expect(await held(ext)).toEqual({ [SITE]: false, [OTHER]: false });
      expect((await background(ext.worker)).access).toHaveLength(1);
      expect((await background(ext.worker)).access[0]?.split(' ')[0]).toBe('removed');

      await ext.grant([SITE]);
      expect(await held(ext)).toEqual({ [SITE]: true, [OTHER]: false });
      expect((await background(ext.worker)).access.at(-1)).toBe(`added ${SITE}`);
      expect(await activeTab(ext)).toBe(page.url());
    });
  });

  test('a host the copy does not declare is refused by name, and nothing changes', async ({ ext }) => {
    await expect(ext.grant(['http://example.com/*'])).rejects.toThrow(
      'grant http://example.com/*: the copy does not declare it in host_permissions',
    );
    await expect(ext.revoke([SITE, 'https://localhost/*'])).rejects.toThrow(
      'revoke https://localhost/*: the copy does not declare it',
    );
    expect(await held(ext)).toEqual({ [SITE]: true, [OTHER]: true });
    expect((await background(ext.worker)).access).toEqual([]);
  });
});

test.describe('the service worker', () => {
  /** The targets of the extension's service worker that run now, as the browser lists them. */
  const running = async (ext: { context: BrowserContext; id: string }) => {
    const cdp = await (ext.context.browser() as Browser).newBrowserCDPSession();
    const { targetInfos } = await cdp.send('Target.getTargets');
    await cdp.detach();

    return targetInfos.filter(
      (each) => each.type === 'service_worker' && each.url.startsWith(`chrome-extension://${ext.id}/`),
    ).length;
  };
  /** The alarms the probe fired, from the session storage: the worker that fired one may be gone. */
  const fired = async (ext: { storage: { session: { get(keys: string[]): Promise<Record<string, unknown>> } } }) =>
    ((await ext.storage.session.get(['fired'])).fired ?? []) as { name: string; by: string }[];

  test('stopped, its target is gone; woken, a new run of its script answers, with the session storage kept', async ({
    ext,
    site,
  }) => {
    await site();
    const first = (await background(ext.worker)).instance;
    await ext.storage.session.set({ kept: 'across the stop' });
    expect(await running(ext)).toBe(1);

    await ext.stopWorker();
    expect(await running(ext)).toBe(0);
    // Stopped for real: nothing answers.
    const answer = await Promise.race([
      ext.worker.evaluate(() => 'answers'),
      new Promise((resolve) => setTimeout(() => resolve('no answer in 1 s'), 1_000)),
    ]);
    expect(answer).toBe('no answer in 1 s');

    await ext.wakeWorker();
    expect(await running(ext)).toBe(1);
    const woken = await background(ext.worker);
    expect(woken.instance).not.toBe(first);
    // What the worker held in memory went with it; the session storage stayed.
    expect(woken.opened).toEqual([]);
    expect(woken.session).toMatchObject({ kept: 'across the stop' });

    await ext.restartWorker();
    const again = await background(ext.worker);
    expect(again.instance).not.toBe(woken.instance);
    // The page of the extension that drives it opened behind the site: no tab came to the front.
    expect(again.activated).toBe(0);
    expect(ext.context.pages().map((each) => each.url())).not.toContainEqual(expect.stringContaining('manifest.json'));
  });

  test('an alarm fires on demand: on the running worker, and after a stop', async ({ ext }) => {
    const first = (await background(ext.worker)).instance;

    // Twice: the first alarm of a new browser fires at once, the next ones about 1 s after their time.
    await ext.fireAlarm('hourly');
    await ext.fireAlarm('hourly');
    // Fired when the call returns: its period stays, and its next time is one period from now.
    const hourly = await ext.worker.evaluate(() =>
      (
        globalThis as unknown as {
          chrome: { alarms: { get(n: string): Promise<{ periodInMinutes?: number; scheduledTime: number }> } };
        }
      ).chrome.alarms.get('hourly'),
    );
    expect(hourly.periodInMinutes).toBe(60);
    expect(hourly.scheduledTime).toBeGreaterThan(Date.now() + 59 * 60_000);
    await expect
      .poll(() => fired(ext))
      .toEqual([
        { name: 'hourly', by: first },
        { name: 'hourly', by: first },
      ]);

    await ext.stopWorker();
    await ext.fireAlarm('tomorrow');
    expect(await running(ext)).toBe(1);
    const woken = (await background(ext.worker)).instance;
    expect(woken).not.toBe(first);
    await expect
      .poll(() => fired(ext))
      .toEqual([
        { name: 'hourly', by: first },
        { name: 'hourly', by: first },
        { name: 'tomorrow', by: woken },
      ]);

    await expect(ext.fireAlarm('never')).rejects.toThrow(
      'fire the alarm never: the extension set no alarm of that name',
    );
  });
});

test.describe('the launch', () => {
  test('that fails leaves no profile behind', async ({ probe }, testInfo) => {
    const parent = testInfo.outputPath('profiles');
    fs.mkdirSync(parent);

    await expect(
      launch({
        from: probe,
        to: testInfo.outputPath('copy'),
        profileParent: parent,
        context: { executablePath: path.join(parent, 'no-browser-here') },
      }),
    ).rejects.toThrow();
    expect(fs.readdirSync(parent)).toEqual([]);
  });

  test('says which port the real popup misses, rather than a missing file', async ({ ext, site }) => {
    fs.rmSync(path.join(ext.profile, 'DevToolsActivePort'));

    await expect(ext.popup({ on: await site() })).rejects.toThrow('gives no port (no file)');
  });
});
