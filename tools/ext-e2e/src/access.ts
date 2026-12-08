import type { BrowserContext, Page, Worker } from '@playwright/test';
import type { Manifest } from './launch.ts';

/**
 * The access of the extension to a site, given and withheld during a spec, as a person sets it in
 * « Site access » of `chrome://extensions` (FRU-764).
 *
 * The browser's prompt is never answered here: nothing of CDP or of the page answers it (FRU-740).
 * The tool calls the API of `chrome://extensions` (`chrome.developerPrivate`) in a tab of that page,
 * opened behind the active tab and closed after the call. Measured on Chromium 156:
 *
 * - it acts only on a host of `host_permissions`. For a host the copy does not declare, the call
 *   answers with no error and changes nothing; for a host of `optional_host_permissions`, the same.
 *   So the tool checks the host against the copy first, and reads `permissions.contains` after.
 * - `updateExtensionConfiguration({ hostAccess: 'ON_CLICK' })` withholds every host: the refusal.
 * - the extension receives `permissions.onAdded` and `onRemoved`, as for a person.
 */

/** The only `chrome.*` calls of this file: from the service worker, and from `chrome://extensions`. */
declare const chrome: {
  tabs: { create(properties: { url: string; active: boolean }): Promise<{ id?: number }> };
  permissions: { contains(permissions: { origins: string[] }): Promise<boolean> };
  developerPrivate: {
    addHostPermission(id: string, host: string): Promise<void>;
    removeHostPermission(id: string, host: string): Promise<void>;
    updateExtensionConfiguration(update: { extensionId: string; hostAccess: string }): Promise<void>;
  };
};

/** What the access needs of a loaded extension. */
export type Holder = { context: BrowserContext; worker: Worker; id: string; manifest: Manifest };

const SETTINGS = 'chrome://extensions/';

/** How long the settings page and the change of access may take. */
const WITHIN = 10_000;

/**
 * The hosts of `hosts` that the copy declares, or an error that names the first one it does not.
 * The match is exact: the browser grants a pattern of the manifest, not a part of one.
 */
function declared(holder: Holder, hosts: readonly string[], verb: string): string[] {
  if (hosts.length === 0) throw new Error(`${verb}: no host given`);
  const known = holder.manifest.host_permissions ?? [];
  for (const host of hosts) {
    if (!known.includes(host)) {
      throw new Error(
        `${verb} ${host}: the copy does not declare it in host_permissions (${known.join(', ') || 'none'}). ` +
          'The browser gives and withholds only a host of the manifest: add it to extHosts.',
      );
    }
  }

  return [...hosts];
}

/**
 * Runs `call` in a tab of `chrome://extensions`, opened behind the active tab by the service worker,
 * and closes the tab. A tab that the spec opened would take the place of the active tab: the popup
 * and the side panel act on that one.
 */
async function inSettings(holder: Holder, call: (settings: Page) => Promise<void>): Promise<void> {
  const before = new Set(holder.context.pages());
  await holder.worker.evaluate((url) => chrome.tabs.create({ url, active: false }), SETTINGS);
  const end = Date.now() + WITHIN;
  let settings: Page | undefined;
  while (settings === undefined) {
    settings = holder.context.pages().find((page) => !before.has(page) && page.url().startsWith(SETTINGS));
    if (settings !== undefined) break;
    if (Date.now() > end) throw new Error(`no tab of ${SETTINGS} in ${WITHIN} ms`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  try {
    await settings.waitForFunction(() => typeof chrome.developerPrivate?.addHostPermission === 'function', null, {
      timeout: WITHIN,
    });
    await call(settings);
  } finally {
    await settings.close();
  }
}

/** Waits until the extension holds every host of `hosts` (`held: true`) or none of them. */
async function untilHeld(holder: Holder, hosts: readonly string[], held: boolean, verb: string): Promise<void> {
  const end = Date.now() + WITHIN;
  for (;;) {
    const answers = await holder.worker.evaluate(
      (origins) => Promise.all(origins.map((origin) => chrome.permissions.contains({ origins: [origin] }))),
      [...hosts],
    );
    if (answers.every((each) => each === held)) return;
    if (Date.now() > end) {
      const wrong = hosts.filter((_, index) => answers[index] !== held);
      throw new Error(
        `${verb}: the extension still ${held ? 'lacks' : 'holds'} ${wrong.join(', ')} after ${WITHIN} ms`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Gives the extension the hosts, as « Site access » does. Each one must be in the copy's manifest. */
export async function grant(holder: Holder, hosts: readonly string[]): Promise<void> {
  const given = declared(holder, hosts, 'grant');
  await inSettings(holder, (settings) =>
    settings.evaluate(
      async ({ id, all }) => {
        for (const host of all) await chrome.developerPrivate.addHostPermission(id, host);
      },
      { id: holder.id, all: given },
    ),
  );
  await untilHeld(holder, given, true, 'grant');
}

/** Withholds the hosts from the extension, as « Site access » does. Each one must be in the manifest. */
export async function revoke(holder: Holder, hosts: readonly string[]): Promise<void> {
  const taken = declared(holder, hosts, 'revoke');
  await inSettings(holder, (settings) =>
    settings.evaluate(
      async ({ id, all }) => {
        for (const host of all) await chrome.developerPrivate.removeHostPermission(id, host);
      },
      { id: holder.id, all: taken },
    ),
  );
  await untilHeld(holder, taken, false, 'revoke');
}

/**
 * The refusal: every host of the manifest withheld, as a person who sets « On click » in « Site
 * access ». The hosts stay declared, so `grant` gives one back.
 */
export async function refuseAll(holder: Holder): Promise<void> {
  const hosts = holder.manifest.host_permissions ?? [];
  if (hosts.length === 0) {
    throw new Error('refuse the hosts: the copy declares none in host_permissions. Give them with extHosts.');
  }
  await inSettings(holder, (settings) =>
    settings.evaluate(
      (id) => chrome.developerPrivate.updateExtensionConfiguration({ extensionId: id, hostAccess: 'ON_CLICK' }),
      holder.id,
    ),
  );
  await untilHeld(holder, hosts, false, 'refuse the hosts');
}
