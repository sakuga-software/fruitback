import fs from 'node:fs';
import path from 'node:path';
import { type Browser, type BrowserContext, type CDPSession, type Page, type Worker, chromium } from '@playwright/test';
import type { Manifest } from './launch.ts';

/**
 * The surfaces of an extension that a spec drives: the popup, the side panel, the options page, the
 * storage and the badge (FRU-762, FRU-763). Each one goes through the browser, never through the code
 * of the extension.
 */

/** The only `chrome.*` calls the tool makes, from the service worker of the extension. */
declare const chrome: {
  tabs: {
    create(properties: { url: string; active: boolean }): Promise<unknown>;
    query(filter: object): Promise<{ id?: number; url?: string }[]>;
  };
  action: { getBadgeText(details: { tabId: number }): Promise<string> };
  sidePanel: {
    getPanelBehavior(): Promise<{ openPanelOnActionClick?: boolean }>;
    setPanelBehavior(behavior: { openPanelOnActionClick: boolean }): Promise<void>;
  };
};

/** What the surfaces need of a loaded extension. */
export type Loaded = {
  context: BrowserContext;
  worker: Worker;
  id: string;
  /** The profile of the browser: it holds the port of the second connection. */
  profile: string;
  manifest: Manifest;
  /** The second connections the popups opened, closed with the browser. */
  connections: Browser[];
};

export type Popup = {
  page: Page;
  /**
   * `action`: the real popup, opened by the click on the icon, with `activeTab`. Its `Page` belongs
   * to a second connection: the routes of the spec's context do not apply to it. `opened`: the real
   * popup that the extension opened itself (`action.openPopup`), taken as it is, a `Page` of a second
   * connection too. `tab`: the popup page in a tab behind the site, with no `activeTab`.
   */
  kind: 'action' | 'opened' | 'tab';
};

type Target = { targetId: string; type: string; url: string };

/** How long a surface may take to appear. */
const APPEARS_WITHIN = 10_000;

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

async function targets(cdp: CDPSession, type?: string): Promise<Target[]> {
  const { targetInfos } = await cdp.send(
    'Target.getTargets',
    type === undefined ? {} : { filter: [{ type, exclude: false }] },
  );

  return targetInfos;
}

/** The tab target of `site`: `triggerAction` wants it, not the target of the page. */
async function tabOf(cdp: CDPSession, site: Page): Promise<string> {
  const tabs = (await targets(cdp, 'tab')).filter((each) => each.url === site.url());
  if (tabs.length !== 1) {
    throw new Error(`${tabs.length} tabs show ${site.url()}: give the site an address of its own`);
  }

  return (tabs[0] as Target).targetId;
}

async function until<T>(read: () => Promise<T | undefined>, what: string): Promise<T> {
  const end = Date.now() + APPEARS_WITHIN;
  while (Date.now() < end) {
    const found = await read();
    if (found !== undefined) return found;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`${what} did not appear in ${APPEARS_WITHIN} ms`);
}

/** The path of the popup in the manifest, with no leading slash. */
function popupPath(manifest: Manifest): string {
  const popup = manifest.action?.default_popup;
  if (popup === undefined) throw new Error('the manifest declares no action.default_popup');

  return popup.replace(/^\//, '');
}

export async function openPopup(loaded: Loaded, site: Page, via: Popup['kind']): Promise<Popup> {
  const path = popupPath(loaded.manifest);
  if (via === 'action') {
    const page = await popupByAction(loaded, site);
    if (page !== undefined) return { page, kind: 'action' };
  }

  return { page: await popupInTab(loaded, site, path), kind: 'tab' };
}

/**
 * The popup page in a tab of its own, opened behind `site`: the popup acts on the active tab of its
 * window, so `site` stays that tab. It has no `activeTab`, which only the click on the icon grants.
 */
export async function popupInTab(
  loaded: Pick<Loaded, 'context' | 'worker' | 'id'>,
  site: Page,
  popup: string,
): Promise<Page> {
  await site.bringToFront();
  const url = `chrome-extension://${loaded.id}/${popup}`;
  await loaded.worker.evaluate(async (popupUrl) => {
    await chrome.tabs.create({ url: popupUrl, active: false });
  }, url);

  return until(async () => loaded.context.pages().find((page) => page.url() === url), `the popup ${url} in a tab`);
}

/**
 * The real popup: `Extensions.triggerAction` on the tab of `site`, then the new page of the
 * extension as a `Page` of a second connection. That connection lists only the targets that exist
 * when it connects, so it connects after the click. Answers `undefined` when this Chromium has no
 * `triggerAction`.
 */
async function popupByAction(loaded: Loaded, site: Page): Promise<Page | undefined> {
  await site.bringToFront();
  const prefix = `chrome-extension://${loaded.id}/`;
  const target = await browserSession(loaded.context, async (cdp) => {
    const pagesOfTheExtension = async () =>
      (await targets(cdp)).filter((each) => each.type === 'page' && each.url.startsWith(prefix));
    const before = new Set((await pagesOfTheExtension()).map((each) => each.targetId));
    try {
      await cdp.send('Extensions.triggerAction', { id: loaded.id, targetId: await tabOf(cdp, site) });
    } catch (error) {
      // A Chromium that does not know the method says so; any other refusal is an error of the spec.
      if (String(error).includes("'Extensions.triggerAction' wasn't found")) return undefined;
      throw error;
    }

    return until(
      async () => (await pagesOfTheExtension()).find((each) => !before.has(each.targetId)),
      'the page that the click on the icon opens',
    );
  });
  if (target === undefined) return undefined;

  const port = debuggingPort(loaded.profile);
  const connection = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  loaded.connections.push(connection);
  for (const page of connection.contexts().flatMap((context) => context.pages())) {
    if (page.url() !== target.url) continue;
    const session = await page.context().newCDPSession(page);
    const { targetInfo } = await session.send('Target.getTargetInfo');
    await session.detach().catch(() => undefined);
    if (targetInfo.targetId !== target.targetId) continue;
    // The connection serves this popup only: it goes with it.
    page.once('close', () => void connection.close().catch(() => undefined));
    await page.waitForLoadState('domcontentloaded');

    return page;
  }
  await connection.close();
  throw new Error(`the second connection lists no page of ${target.url}`);
}

/**
 * The port Chromium chose for `--remote-debugging-port=0`: the first line of `DevToolsActivePort`
 * in the profile. Chromium writes it at its start, before any page of the extension opens.
 */
function debuggingPort(profile: string): number {
  const file = path.join(profile, 'DevToolsActivePort');
  const line = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n')[0] : undefined;
  const port = Number(line);
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error(
      `${file} gives no port (${line === undefined ? 'no file' : `« ${line} »`}): the browser was not started with --remote-debugging-port=0 by launch()`,
    );
  }

  return port;
}

/** The options page of the manifest, in a tab of its own. */
export async function openOptions(loaded: Pick<Loaded, 'context' | 'id' | 'manifest'>): Promise<Page> {
  const options = loaded.manifest.options_ui?.page ?? loaded.manifest.options_page;
  if (options === undefined) throw new Error('the manifest declares no options_ui.page and no options_page');
  const page = await loaded.context.newPage();
  await page.goto(`chrome-extension://${loaded.id}/${options.replace(/^\//, '')}`);

  return page;
}

export type StorageArea = {
  /** The items of the area, or only `keys`. */
  get(keys?: string[]): Promise<Record<string, unknown>>;
  /** Merges `values` into the area. */
  set(values: Record<string, unknown>): Promise<void>;
  clear(): Promise<void>;
};

/**
 * One storage area through `Extensions.getStorageItems`, `setStorageItems` and `clearStorageItems`.
 *
 * Measured (FRU-740): sent to the session of the browser, they answer « No associated browser
 * context ». Sent to a target of the extension, its service worker or one of its pages, they work.
 */
export function storageArea(loaded: Pick<Loaded, 'context' | 'id'>, area: 'local' | 'session'): StorageArea {
  const call = <T>(method: string, params: object) =>
    browserSession(loaded.context, async (cdp) =>
      sendToTarget<T>(cdp, await targetOfTheExtension(cdp, loaded.id), method, {
        id: loaded.id,
        storageArea: area,
        ...params,
      }),
    );

  return {
    get: async (keys) =>
      (await call<{ data: Record<string, unknown> }>('Extensions.getStorageItems', keys === undefined ? {} : { keys }))
        .data,
    set: async (values) => {
      await call('Extensions.setStorageItems', { values });
    },
    clear: async () => {
      await call('Extensions.clearStorageItems', {});
    },
  };
}

/** The service worker of the extension, or one of its pages when the worker is stopped. */
async function targetOfTheExtension(cdp: CDPSession, id: string): Promise<string> {
  const prefix = `chrome-extension://${id}/`;
  const ofTheExtension = (await targets(cdp)).filter((each) => each.url.startsWith(prefix));
  const target = ofTheExtension.find((each) => each.type === 'service_worker') ?? ofTheExtension[0];
  if (target === undefined) throw new Error(`no target of the extension ${id}: no worker runs and no page is open`);

  return target.targetId;
}

/**
 * Sends `method` to a target through the session of the browser. Playwright gives no `CDPSession`
 * for a service worker, so the message goes by `Target.sendMessageToTarget`.
 */
async function sendToTarget<T>(cdp: CDPSession, targetId: string, method: string, params: object): Promise<T> {
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: false });
  try {
    return await new Promise<T>((resolve, reject) => {
      const listener = (event: { sessionId: string; message: string }) => {
        if (event.sessionId !== sessionId) return;
        const message = JSON.parse(event.message) as { id?: number; result?: T; error?: { message: string } };
        if (message.id !== 1) return;
        cdp.off('Target.receivedMessageFromTarget', listener);
        if (message.error === undefined) resolve(message.result as T);
        else reject(new Error(`${method}: ${message.error.message}`));
      };
      cdp.on('Target.receivedMessageFromTarget', listener);
      cdp
        .send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id: 1, method, params }) })
        .catch(reject);
    });
  } finally {
    await cdp.send('Target.detachFromTarget', { sessionId }).catch(() => undefined);
  }
}

/**
 * The text of the badge on the tab of `site`: the text of that tab, or the text of every tab when
 * the extension set none for it.
 *
 * The service worker finds the tab by its address, which it reads only for a host the copy holds.
 * No fallback on the active tab: bringing a tab to the front fires `tabs.onActivated`, and the
 * extension may change its badge then.
 */
export async function badgeOf(loaded: Pick<Loaded, 'worker'>, site: Page): Promise<string> {
  const answer = await loaded.worker.evaluate(
    async (url): Promise<{ text?: string; tabs?: number; unread?: number }> => {
      const tabs = await chrome.tabs.query({});
      const shown = tabs.filter((tab) => tab.url === url);
      if (shown.length !== 1) return { tabs: shown.length, unread: tabs.filter((tab) => tab.url === undefined).length };

      return { text: await chrome.action.getBadgeText({ tabId: shown[0]?.id as number }) };
    },
    site.url(),
  );
  if (answer.text !== undefined) return answer.text;
  throw new Error(
    (answer.tabs ?? 0) > 1
      ? `${answer.tabs} tabs show ${site.url()}: give the site an address of its own`
      : `the worker sees no tab of ${site.url()} (${answer.unread} tabs it cannot read): the copy must hold the host of the site`,
  );
}
