import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { serveSite, writeProbe } from '../tools/ext-e2e/spikes/probe.ts';
import { test as base, expect, launch } from '../tools/ext-e2e/src/index.ts';

/**
 * The tests of the e2e tool of the extensions (FRU-762), one per surface: the popup, the options
 * page, the storage and the badge. Each one fails when the tool hands over something else than the
 * real surface.
 *
 * They drive the probe of the spikes (`tools/ext-e2e/spikes/probe.ts`), a small extension that
 * knows nothing of Fruitback, and its page on a free port. They are in this folder so the parts of
 * the E2E suite run them: they need none of its servers.
 */

/** What `probe()` answers in a page of the probe. */
type Seen = { page: string; activeTabUrl: string | null; asked: string | null };
/** What `probe()` answers in its service worker. */
type Background = { opened: string[]; storage: Record<string, unknown>; session: Record<string, unknown> };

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
    const marked = await site('/?badge=7');
    const plain = await site('/');

    await expect.poll(() => ext.badge({ on: marked })).toBe('7');
    expect(await ext.badge({ on: plain })).toBe('all');

    // The control: a tab whose address the copy cannot read is refused, not read as another tab.
    const unread = await ext.context.newPage();
    await unread.goto(origin.replace('localhost', '127.0.0.1'));
    await expect(ext.badge({ on: unread })).rejects.toThrow('the copy must hold the host of the site');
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
