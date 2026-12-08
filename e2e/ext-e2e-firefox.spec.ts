import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { serveSite, writeProbe } from '../tools/ext-e2e/spikes/probe.ts';
import { type FirefoxPage, test as base, expect } from '../tools/ext-e2e/src/index.ts';

/**
 * The tests of the Firefox driver of the e2e tool (FRU-766), one per surface: the popup, the real
 * click, the capture, the options page and the hosts of the copy. Each one fails when the driver
 * hands over something else than the page of the extension, or a click that is not an input.
 *
 * They drive the probe of the spikes in the Firefox of `@playwright/test`, through WebDriver BiDi.
 * They need none of the servers of the suite.
 */

/** What `probe()` answers in a page of the probe. */
type Seen = { page: string; activeTabUrl: string | null; asked: string | null };

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const test = base.extend<object, { probe: string; origin: string }>({
  origin: [
    // oxlint-disable-next-line no-empty-pattern -- Playwright reads the fixtures a fixture needs from this pattern.
    async ({}, use) => {
      const served = await serveSite(0);
      await use(served.origin);
      await served.stop();
    },
    { scope: 'worker' },
  ],
  probe: [
    async ({ origin }, use) => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ext-e2e-firefox-probe-'));
      // Not `options.html`: a driver that guessed the path would open a page that does not exist.
      await use(
        writeProbe(path.join(root, 'probe'), {
          browser: 'firefox',
          optionsPage: 'settings.html',
          optionalHosts: [`${origin}/*`],
        }),
      );
      fs.rmSync(root, { recursive: true, force: true });
    },
    { scope: 'worker' },
  ],
  extPath: async ({ probe }, use) => use(probe),
});

type Permissions = { browser: { permissions: { contains(request: { origins: string[] }): Promise<boolean> } } };

/** Whether the extension holds `host`, as the extension API of the page says. */
const holds = (page: FirefoxPage, host: string) =>
  page.evaluate(
    (asked: string) => (globalThis as unknown as Permissions).browser.permissions.contains({ origins: [asked] }),
    host,
  );

test('the popup is its page in a tab, a page of the extension, and the capture shows it', async ({ extFirefox }) => {
  const { page, kind } = await extFirefox.popup();

  expect(kind).toBe('tab');
  expect(extFirefox.version).toMatch(/^\d+\./);
  expect(page.url()).toBe(`${extFirefox.origin}/popup.html`);
  expect(await page.textContent('h1')).toBe('Probe popup');
  // The page runs as the extension: it reads the extension API.
  expect(
    await page.evaluate(() => (globalThis as unknown as { probe(): Promise<Seen> }).probe().then((seen) => seen.page)),
  ).toBe('/popup.html');

  const shot = await page.screenshot({ path: test.info().outputPath('firefox-popup.png') });
  expect(shot.subarray(0, PNG.length)).toEqual(PNG);
  // A capture of another tab, or of nothing, is the blank page.
  const blank = await extFirefox.newPage('about:blank');
  expect(shot.equals(await blank.screenshot())).toBe(false);
  await test.info().attach('firefox-popup', { body: shot, contentType: 'image/png' });
});

test('a click is an input of the person: the host it asks for is given, with no prompt', async ({
  extFirefox,
  origin,
}) => {
  const { page } = await extFirefox.popup();
  const host = `${origin}/*`;
  await page.evaluate((asked) => {
    document.body.dataset.origin = asked;
  }, host);
  expect(await holds(page, host)).toBe(false);
  const before = await page.screenshot();

  await page.click('#ask');

  // `permissions.request` runs only from a handler of an input: a click from a script is refused.
  await expect.poll(() => page.textContent('#state')).toBe('granted');
  expect(await holds(page, host)).toBe(true);
  // The capture follows the page: the state it shows changed.
  expect((await page.screenshot()).equals(before)).toBe(false);
});

test('a click on an element that is not there says which one', async ({ extFirefox }) => {
  const { page } = await extFirefox.popup();

  await expect(page.click('#nowhere', { timeout: 300 })).rejects.toThrow(
    `no element matches #nowhere in ${extFirefox.origin}/popup.html after 300 ms`,
  );
});

test('the options page is the one of the manifest, a page of the extension', async ({ extFirefox }) => {
  const options = await extFirefox.options();

  expect(options.url()).toBe(`${extFirefox.origin}/settings.html`);
  expect(await options.textContent('h1')).toBe('Probe options');
  expect(
    await options.evaluate(
      () => (globalThis as unknown as { browser: { runtime: { id: string } } }).browser.runtime.id,
    ),
  ).toBe(extFirefox.id);
});

test.describe('the hosts of the copy', () => {
  test.use({ extHosts: ['http://127.0.0.1/*'] });

  test('are given at install, with no prompt', async ({ extFirefox }) => {
    const { page } = await extFirefox.popup();

    expect(extFirefox.manifest.host_permissions).toEqual(['http://127.0.0.1/*']);
    expect(await holds(page, 'http://127.0.0.1/*')).toBe(true);
  });
});

test('what Firefox does not allow throws, and says so', async ({ extFirefox }) => {
  await expect(extFirefox.sidePanel()).rejects.toThrow('ext.sidePanel() is not in Firefox');
  await expect(extFirefox.badge()).rejects.toThrow('ext.badge() is not in Firefox');
  await expect(extFirefox.grant()).rejects.toThrow('ext.grant() is not in Firefox');
  await expect(extFirefox.stopWorker()).rejects.toThrow('ext.stopWorker() is not in Firefox');
  await expect(extFirefox.fireAlarm()).rejects.toThrow('ext.fireAlarm() is not in Firefox');
  await expect(extFirefox.storage.local.get()).rejects.toThrow('ext.storage.local is not in Firefox');
  await expect(extFirefox.popup({ via: 'opened' })).rejects.toThrow("popup({ via: 'opened' }) is not in Firefox");
});
