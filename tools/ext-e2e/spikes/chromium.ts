import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type BrowserContext, type CDPSession, type Page, type Worker, chromium } from '@playwright/test';
import { type Measure, report, serveSite, writeProbe } from './probe.ts';

/**
 * Step 1 of FRU-740, in Chromium: the measures the tool depends on, with the Chromium of the
 * repository's Playwright, headless as in CI.
 *
 *   node tools/ext-e2e/spikes/chromium.ts <output folder> [port]
 *
 * Each measure prints one JSON line. Captures go to the output folder. Nothing here is a test:
 * a measure that fails is a result, and the run goes on.
 */

const out = path.resolve(process.argv[2] ?? 'ext-e2e-spikes');
const port = Number(process.argv[3] ?? 47431);
const UNSAFE = '--enable-unsafe-extension-debugging';
fs.mkdirSync(out, { recursive: true });

type Target = { targetId: string; url: string; type: string };
type Loaded = { context: BrowserContext; worker: Worker; id: string; directory: string; cdp: CDPSession; root: string };

async function launch(name: string, options: Parameters<typeof writeProbe>[1], args: string[] = []): Promise<Loaded> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `ext-e2e-${name}-`));
  const directory = writeProbe(path.join(root, 'probe'), options);
  const context = await chromium.launchPersistentContext(path.join(root, 'profile'), {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${directory}`, `--load-extension=${directory}`, ...args],
  });
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const browser = context.browser();
  if (browser === null) throw new Error('no browser behind this context');
  const cdp = await browser.newBrowserCDPSession();

  return { context, worker, id: new URL(worker.url()).host, directory, cdp, root };
}

async function close(loaded: Loaded): Promise<void> {
  await loaded.cdp.detach().catch(() => undefined);
  await loaded.context.close().catch(() => undefined);
  fs.rmSync(loaded.root, { recursive: true, force: true });
}

async function targets(cdp: CDPSession): Promise<Target[]> {
  const { targetInfos } = (await cdp.send('Target.getTargets')) as { targetInfos: Target[] };

  return targetInfos;
}

async function waitForTarget(cdp: CDPSession, ending: string, timeout = 5_000): Promise<Target | undefined> {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const found = (await targets(cdp)).find((each) => each.url.endsWith(ending));
    if (found !== undefined) return found;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  return undefined;
}

/** The tab target of `url`: `triggerAction` wants it, not the page target. */
async function tabOf(cdp: CDPSession, url: string): Promise<string> {
  const { targetInfos } = (await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] } as never)) as {
    targetInfos: Target[];
  };
  const tab = targetInfos.find((each) => each.url === url);
  if (tab === undefined) throw new Error(`no tab shows ${url}`);

  return tab.targetId;
}

/**
 * Sends `method` to a target that Playwright gives no `Page` for, through the browser session.
 * This is what `e2e/side-panel.ts` does today: JavaScript as strings.
 */
async function sendToTarget<T>(cdp: CDPSession, targetId: string, method: string, params: object): Promise<T> {
  const { sessionId } = (await cdp.send('Target.attachToTarget', { targetId, flatten: false })) as {
    sessionId: string;
  };
  try {
    return await new Promise<T>((resolve, reject) => {
      const listener = (event: { sessionId: string; message: string }) => {
        if (event.sessionId !== sessionId) return;
        const message = JSON.parse(event.message) as { id?: number; result?: T; error?: { message: string } };
        if (message.id !== 1) return;
        cdp.off('Target.receivedMessageFromTarget', listener);
        if (message.error !== undefined) reject(new Error(message.error.message));
        else resolve(message.result as T);
      };
      cdp.on('Target.receivedMessageFromTarget', listener);
      void cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id: 1, method, params }) });
    });
  } finally {
    await cdp.send('Target.detachFromTarget', { sessionId }).catch(() => undefined);
  }
}

async function evaluateIn<T>(cdp: CDPSession, targetId: string, expression: string, userGesture = false): Promise<T> {
  // The page script may not have run yet when the target appears.
  for (let tries = 0; tries < 100; tries += 1) {
    const ready = await sendToTarget<{ result: { value: string } }>(cdp, targetId, 'Runtime.evaluate', {
      expression: 'typeof globalThis.probe',
      returnByValue: true,
    });
    if (ready.result.value === 'function') break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const answer = await sendToTarget<{ result: { value: T }; exceptionDetails?: { text: string } }>(
    cdp,
    targetId,
    'Runtime.evaluate',
    { expression, returnByValue: true, awaitPromise: true, userGesture },
  );
  if (answer.exceptionDetails !== undefined) throw new Error(JSON.stringify(answer.exceptionDetails));

  return answer.result.value;
}

async function capture(cdp: CDPSession, targetId: string, file: string): Promise<string> {
  const { data } = await sendToTarget<{ data: string }>(cdp, targetId, 'Page.captureScreenshot', {});
  fs.writeFileSync(path.join(out, file), Buffer.from(data, 'base64'));

  return file;
}

async function measure(name: string, run: () => Promise<Measure>): Promise<void> {
  try {
    report(await run());
  } catch (error) {
    report({ measure: name, ok: false, facts: { error: String(error).split('\n')[0] } });
  }
}

const site = await serveSite(port);
const SITE = `${site.origin}/`;

try {
  report({
    measure: 'browser',
    ok: true,
    facts: {
      executable: path.relative(os.homedir(), chromium.executablePath()),
      platform: `${os.platform()} ${os.arch()}`,
    },
  });

  // 1. `Extensions.triggerAction`: the click on the icon, in the Chromium of CI, with and without the flag.
  for (const args of [[], [UNSAFE]]) {
    await measure(`triggerAction ${args.join(' ') || '(no flag)'}`, async () => {
      const loaded = await launch('action', { browser: 'chromium' }, args);
      try {
        const version = (await loaded.cdp.send('Browser.getVersion')) as { product: string };
        const page = await loaded.context.newPage();
        await page.goto(SITE);
        const started = performance.now();
        await loaded.cdp.send(
          'Extensions.triggerAction' as never,
          {
            id: loaded.id,
            targetId: await tabOf(loaded.cdp, SITE),
          } as never,
        );
        const popup = await waitForTarget(loaded.cdp, '/popup.html');
        const openedIn = Math.round(performance.now() - started);
        if (popup === undefined) return { measure: 'triggerAction', ok: false, facts: { version: version.product } };
        const seen = await evaluateIn<{ activeTabUrl: string | null }>(loaded.cdp, popup.targetId, 'probe()');
        const shot = await capture(loaded.cdp, popup.targetId, `chromium-popup${args.length ? '-unsafe' : ''}.png`);
        // Stability: open and close the real popup 20 times.
        const times: number[] = [];
        let failures = 0;
        for (let round = 0; round < 20; round += 1) {
          const open = (await targets(loaded.cdp)).find((each) => each.url.endsWith('/popup.html'));
          if (open !== undefined) await loaded.cdp.send('Target.closeTarget', { targetId: open.targetId });
          await page.bringToFront();
          const start = performance.now();
          await loaded.cdp.send(
            'Extensions.triggerAction' as never,
            {
              id: loaded.id,
              targetId: await tabOf(loaded.cdp, SITE),
            } as never,
          );
          if ((await waitForTarget(loaded.cdp, '/popup.html')) === undefined) failures += 1;
          else times.push(Math.round(performance.now() - start));
        }
        times.sort((a, b) => a - b);

        return {
          measure: `triggerAction ${args.join(' ') || '(no flag)'}`,
          ok: true,
          facts: {
            version: version.product,
            popupTarget: { type: popup.type, url: popup.url.replace(loaded.id, '<id>') },
            openedInMs: openedIn,
            // `activeTab` is granted only by the real click: the address of the tab proves it.
            activeTabUrl: seen.activeTabUrl,
            popupInContextPages: loaded.context.pages().some((each) => each.url().endsWith('/popup.html')),
            repeats: { runs: 20, failures, medianMs: times[Math.floor(times.length / 2)], maxMs: times.at(-1) },
            capture: shot,
          },
        };
      } finally {
        await close(loaded);
      }
    });
  }

  // 2. The side panel as a Playwright `Page`.
  await measure('side panel as a Page', async () => {
    const loaded = await launch('panel', { browser: 'chromium' }, ['--remote-debugging-port=0']);
    try {
      const pagesSeen: string[] = [];
      loaded.context.on('page', (page) => pagesSeen.push(page.url()));
      await loaded.worker.evaluate(() =>
        (
          globalThis as unknown as { chrome: { sidePanel: { setPanelBehavior(o: object): Promise<void> } } }
        ).chrome.sidePanel.setPanelBehavior({
          openPanelOnActionClick: true,
        }),
      );
      const page = await loaded.context.newPage();
      await page.goto(SITE);
      await loaded.cdp.send(
        'Extensions.triggerAction' as never,
        {
          id: loaded.id,
          targetId: await tabOf(loaded.cdp, SITE),
        } as never,
      );
      const panel = await waitForTarget(loaded.cdp, '/panel.html');
      if (panel === undefined) return { measure: 'side panel as a Page', ok: false, facts: { panelTarget: null } };
      const seen = await evaluateIn<{ activeTabUrl: string | null }>(loaded.cdp, panel.targetId, 'probe()');
      const shot = await capture(loaded.cdp, panel.targetId, 'chromium-side-panel.png');
      // A second Playwright connection, over the port: does it list the panel among its pages?
      const portFile = fs.readFileSync(path.join(loaded.root, 'profile', 'DevToolsActivePort'), 'utf8');
      const over = await chromium.connectOverCDP(`http://127.0.0.1:${portFile.split('\n')[0]}`);
      const overPages = over.contexts().flatMap((context) => context.pages().map((each) => each.url()));
      // Driven as a Page: a locator, a click, an evaluate, a screenshot.
      const panelPage = over
        .contexts()
        .flatMap((context) => context.pages())
        .find((each) => each.url().endsWith('/panel.html'));
      const driven = panelPage && {
        heading: await panelPage.locator('h1').textContent(),
        evaluate: await panelPage.evaluate(() => location.pathname),
        clickAsk: await panelPage
          .getByRole('button', { name: 'Ask for the site' })
          .click({ timeout: 3_000 })
          .then(
            () => 'clicked',
            (error: Error) => error.message.split('\n')[0],
          ),
        screenshot: await panelPage.screenshot({ path: path.join(out, 'chromium-side-panel-as-page.png') }).then(
          () => 'chromium-side-panel-as-page.png',
          (error: Error) => error.message.split('\n')[0],
        ),
      };
      // The real popup, opened by the click while this connection is open: is it a Page too?
      const popupEvent = over
        .contexts()[0]
        ?.waitForEvent('page', { timeout: 5_000 })
        .catch(() => undefined);
      await loaded.cdp.send(
        'Extensions.triggerAction' as never,
        {
          id: loaded.id,
          targetId: await tabOf(loaded.cdp, SITE),
        } as never,
      );
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      const popupPage = over
        .contexts()
        .flatMap((context) => context.pages())
        .find((each) => each.url().endsWith('/popup.html'));
      const popupEventUrl = (await popupEvent)?.url().replace(loaded.id, '<id>') ?? null;
      // Playwright's own pages, after a wait: does the event or the list ever give the panel?
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      const facts = {
        panelTarget: { type: panel.type, url: panel.url.replace(loaded.id, '<id>') },
        activeTabUrl: seen.activeTabUrl,
        inContextPages: loaded.context.pages().some((each) => each.url().endsWith('/panel.html')),
        inPageEvents: pagesSeen.some((url) => url.endsWith('/panel.html')),
        inConnectOverCDPPages: overPages.some((url) => url.endsWith('/panel.html')),
        drivenAsPage: driven ?? null,
        // With openPanelOnActionClick, the click toggles the panel rather than opening the popup.
        popupAfterSecondClick: popupPage === undefined ? null : await popupPage.locator('h1').textContent(),
        popupPageEvent: popupEventUrl,
        connectOverCDPPages: overPages.map((url) => url.replace(loaded.id, '<id>')),
        capture: shot,
      };
      await over.close().catch(() => undefined);

      return { measure: 'side panel as a Page', ok: facts.inContextPages || facts.inConnectOverCDPPages, facts };
    } finally {
      await close(loaded);
    }
  });

  // 3. The storage through `Extensions.*StorageItems`, against `worker.evaluate`.
  for (const args of [[], [UNSAFE]]) {
    await measure(`storage by CDP ${args.join(' ') || '(no flag)'}`, async () => {
      const loaded = await launch('storage', { browser: 'chromium' }, args);
      try {
        const facts: Record<string, unknown> = {};
        for (const [method, params] of [
          ['Extensions.getStorageItems', { id: loaded.id, storageArea: 'local' }],
          ['Extensions.setStorageItems', { id: loaded.id, storageArea: 'local', values: { fromCdp: 1 } }],
        ] as const) {
          facts[method] = await loaded.cdp.send(method as never, params as never).then(
            (answer) => ({ answer }),
            (error: Error) => ({ error: error.message.split('\n')[0] }),
          );
        }
        // The same calls on sessions that have a browser context: a page, its tab, the service worker.
        const page = await loaded.context.newPage();
        await page.goto(SITE);
        const pageSession = await loaded.context.newCDPSession(page);
        facts['on a page session: getStorageItems'] = await pageSession
          .send('Extensions.getStorageItems' as never, { id: loaded.id, storageArea: 'local' } as never)
          .then(
            (answer) => ({ answer }),
            (error: Error) => ({ error: error.message.split('\n')[0] }),
          );
        facts['on a page session: setStorageItems'] = await pageSession
          .send(
            'Extensions.setStorageItems' as never,
            {
              id: loaded.id,
              storageArea: 'local',
              values: { fromPageSession: 2 },
            } as never,
          )
          .then(
            (answer) => ({ answer }),
            (error: Error) => ({ error: error.message.split('\n')[0] }),
          );
        const all = await targets(loaded.cdp);
        for (const [label, target] of [
          [
            'tab',
            (await loaded.cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] } as never)) as {
              targetInfos: Target[];
            },
          ],
          ['service_worker', { targetInfos: all.filter((each) => each.type === 'service_worker') }],
        ] as const) {
          const first = target.targetInfos.find((each) => label !== 'tab' || each.url === SITE);
          if (first === undefined) continue;
          facts[`on the ${label} target: setStorageItems`] = await sendToTarget(
            loaded.cdp,
            first.targetId,
            'Extensions.setStorageItems',
            { id: loaded.id, storageArea: 'local', values: { fromTarget: label } },
          ).then(
            (answer) => ({ answer }),
            (error: Error) => ({ error: error.message.split('\n')[0] }),
          );
          facts[`on the ${label} target: getStorageItems`] = await sendToTarget(
            loaded.cdp,
            first.targetId,
            'Extensions.getStorageItems',
            { id: loaded.id, storageArea: 'local' },
          ).then(
            (answer) => ({ answer }),
            (error: Error) => ({ error: error.message.split('\n')[0] }),
          );
        }
        const options = await loaded.context.newPage();
        await options.goto(`chrome-extension://${loaded.id}/options.html`);
        const optionsTarget = (await targets(loaded.cdp)).find((each) => each.url.endsWith('/options.html'));
        if (optionsTarget !== undefined) {
          facts['on an extension page target: getStorageItems'] = await sendToTarget(
            loaded.cdp,
            optionsTarget.targetId,
            'Extensions.getStorageItems',
            { id: loaded.id, storageArea: 'local' },
          ).then(
            (answer) => ({ answer }),
            (error: Error) => ({ error: error.message.split('\n')[0] }),
          );
        }
        facts.workerSees = await loaded.worker.evaluate(() =>
          (
            globalThis as unknown as { chrome: { storage: { local: { get(k: null): Promise<object> } } } }
          ).chrome.storage.local.get(null),
        );
        // A second probe, loaded by the protocol rather than by the flag.
        const second = writeProbe(path.join(loaded.root, 'second'), { browser: 'chromium' });
        const loadedByCdp = await loaded.cdp.send('Extensions.loadUnpacked' as never, { path: second } as never).then(
          (answer) => answer as { id: string },
          (error: Error) => ({ error: error.message.split('\n')[0] }),
        );
        facts['Extensions.loadUnpacked'] = loadedByCdp;
        if ('id' in loadedByCdp) {
          await new Promise((resolve) => setTimeout(resolve, 2_000));
          facts.secondServiceWorker = loaded.context
            .serviceWorkers()
            .some((each) => each.url().startsWith(`chrome-extension://${loadedByCdp.id}/`));
          facts['getStorageItems on the loadUnpacked one'] = await loaded.cdp
            .send('Extensions.getStorageItems' as never, { id: loadedByCdp.id, storageArea: 'local' } as never)
            .then(
              (answer) => ({ answer }),
              (error: Error) => ({ error: error.message.split('\n')[0] }),
            );
        }
        const ok = Object.values(facts).some(
          (each) =>
            typeof each === 'object' && each !== null && 'answer' in each && each !== facts['Extensions.loadUnpacked'],
        );

        return { measure: `storage by CDP ${args.join(' ') || '(no flag)'}`, ok, facts };
      } finally {
        await close(loaded);
      }
    });
  }

  // 4. A host permission given during the test.
  await measure('permission: request in the real popup', async () => {
    const loaded = await launch('ask', { browser: 'chromium', optionalHosts: [`${site.origin}/*`] }, [UNSAFE]);
    try {
      const page = await loaded.context.newPage();
      await page.goto(SITE);
      await loaded.cdp.send(
        'Extensions.triggerAction' as never,
        {
          id: loaded.id,
          targetId: await tabOf(loaded.cdp, SITE),
        } as never,
      );
      const popup = await waitForTarget(loaded.cdp, '/popup.html');
      if (popup === undefined) throw new Error('no popup');
      const origins = JSON.stringify([`${site.origin}/*`]);
      const withoutGesture = await evaluateIn<string>(loaded.cdp, popup.targetId, `ask(${origins})`);
      void evaluateIn(loaded.cdp, popup.targetId, `ask(${origins})`, true).catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 5_000));
      const after = await evaluateIn<{ asked: string } | null>(loaded.cdp, popup.targetId, 'probe()').catch(
        (error: Error) => ({ asked: `popup gone: ${error.message.split('\n')[0]}` }),
      );
      const granted = await loaded.worker.evaluate(
        (origin) =>
          (
            globalThis as unknown as { chrome: { permissions: { contains(o: object): Promise<boolean> } } }
          ).chrome.permissions.contains({
            origins: [origin],
          }),
        `${site.origin}/*`,
      );

      return {
        measure: 'permission: request in the real popup',
        ok: granted,
        facts: { withoutGesture, withGestureAfter5s: after?.asked, grantedAfter: granted },
      };
    } finally {
      await close(loaded);
    }
  });

  // `runtime.reload` would load a rewritten manifest from the copy. The control keeps the manifest as it is.
  await measure('permission: runtime.reload of a copy loaded by --load-extension', async () => {
    const loaded = await launch('reload', { browser: 'chromium' });
    try {
      await loaded.worker
        .evaluate(() => (globalThis as unknown as { chrome: { runtime: { reload(): void } } }).chrome.runtime.reload())
        .catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      const page = await loaded.context.newPage();
      const afterReload = await page.goto(`chrome-extension://${loaded.id}/options.html`).then(
        () => 'the extension answers',
        (error: Error) => error.message.split('\n')[0]?.replace(loaded.id, '<id>'),
      );
      const workers = loaded.context.serviceWorkers().filter((each) => each.url().includes(loaded.id)).length;

      return {
        measure: 'permission: runtime.reload of a copy loaded by --load-extension',
        ok: afterReload === 'the extension answers',
        facts: { manifestChanged: false, afterReload, workersAlive: workers },
      };
    } finally {
      await close(loaded);
    }
  });

  // The site access a person sets in chrome://extensions, through the API of that page.
  for (const kind of ['host in the manifest of the copy', 'optional host'] as const) {
    await measure(`permission: chrome://extensions site access, ${kind}`, async () => {
      const host = `${site.origin}/*`;
      const loaded = await launch(
        'access',
        kind === 'optional host'
          ? { browser: 'chromium', optionalHosts: [host] }
          : { browser: 'chromium', hosts: [host] },
      );
      try {
        type Chrome = {
          chrome: {
            permissions: {
              contains(o: object): Promise<boolean>;
              onAdded: { addListener(f: (p: { origins?: string[] }) => void): void };
              onRemoved: { addListener(f: (p: { origins?: string[] }) => void): void };
            };
          };
          events: string[];
        };
        await loaded.worker.evaluate(() => {
          const scope = globalThis as unknown as Chrome;
          scope.events = [];
          scope.chrome.permissions.onAdded.addListener((p) => scope.events.push(`added ${p.origins?.join(',')}`));
          scope.chrome.permissions.onRemoved.addListener((p) => scope.events.push(`removed ${p.origins?.join(',')}`));
        });
        const contains = () =>
          loaded.worker.evaluate(
            (origin) => (globalThis as unknown as Chrome).chrome.permissions.contains({ origins: [origin] }),
            host,
          );
        const settings = await loaded.context.newPage();
        await settings.goto('chrome://extensions/');
        const call = (expression: string) =>
          settings.evaluate(expression).then(
            () => 'done',
            (error: Error) => `error: ${error.message.split('\n')[0]}`,
          );
        const steps: Record<string, unknown> = { before: await contains() };
        for (const [step, expression] of [
          [
            'withhold (hostAccess ON_CLICK)',
            `chrome.developerPrivate.updateExtensionConfiguration({ extensionId: '${loaded.id}', hostAccess: 'ON_CLICK' })`,
          ],
          ['grant (addHostPermission)', `chrome.developerPrivate.addHostPermission('${loaded.id}', '${host}')`],
          ['revoke (removeHostPermission)', `chrome.developerPrivate.removeHostPermission('${loaded.id}', '${host}')`],
          [
            'grant all (hostAccess ON_ALL_SITES)',
            `chrome.developerPrivate.updateExtensionConfiguration({ extensionId: '${loaded.id}', hostAccess: 'ON_ALL_SITES' })`,
          ],
        ] as const) {
          const started = performance.now();
          const answer = await call(expression);
          steps[step] = { answer, contains: await contains(), ms: Math.round(performance.now() - started) };
        }
        steps.eventsInTheWorker = await loaded.worker.evaluate(() => (globalThis as unknown as Chrome).events);
        const ok = kind !== 'optional host' && steps.before === true;

        return { measure: `permission: chrome://extensions site access, ${kind}`, ok, facts: steps };
      } finally {
        await close(loaded);
      }
    });
  }

  // The real popup as a Page, a real click on a button that asks for the site, then the grant.
  await measure('permission: a pending request in the real popup, then the grant', async () => {
    const host = `${site.origin}/*`;
    const loaded = await launch('pending', { browser: 'chromium', hosts: [host] }, ['--remote-debugging-port=0']);
    try {
      const settings = await loaded.context.newPage();
      await settings.goto('chrome://extensions/');
      await settings.evaluate(
        `chrome.developerPrivate.updateExtensionConfiguration({ extensionId: '${loaded.id}', hostAccess: 'ON_CLICK' })`,
      );
      const page = await loaded.context.newPage();
      await page.goto(SITE);
      await loaded.cdp.send(
        'Extensions.triggerAction' as never,
        {
          id: loaded.id,
          targetId: await tabOf(loaded.cdp, SITE),
        } as never,
      );
      await waitForTarget(loaded.cdp, '/popup.html');
      const portFile = fs.readFileSync(path.join(loaded.root, 'profile', 'DevToolsActivePort'), 'utf8');
      const endpoint = `http://127.0.0.1:${portFile.split('\n')[0]}`;
      let over = await chromium.connectOverCDP(endpoint);
      try {
        const popup = over
          .contexts()
          .flatMap((context) => context.pages())
          .find((each) => each.url().endsWith('/popup.html'));
        if (popup === undefined) throw new Error('the popup is no Page of connectOverCDP');
        const contains = () =>
          loaded.worker.evaluate(
            (origin) =>
              (
                globalThis as unknown as { chrome: { permissions: { contains(o: object): Promise<boolean> } } }
              ).chrome.permissions.contains({
                origins: [origin],
              }),
            host,
          );
        // The prompt takes the focus. Where the window manager moves it, the popup closes, as in Chrome.
        const state = async (each: Page): Promise<string | null> => {
          if (each.isClosed()) return 'popup closed';
          return each
            .locator('#state')
            .textContent({ timeout: 2_000 })
            .catch(() => 'popup closed');
        };
        await popup.getByRole('button', { name: 'Ask for the site' }).click();
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        const afterClick = await state(popup);
        await settings.evaluate(`chrome.developerPrivate.addHostPermission('${loaded.id}', '${host}')`);
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        const afterGrant = await state(popup);
        // Granted first, then the click: the request resolves at once, without a prompt.
        let again: Page = popup;
        const reopened: Record<string, boolean> = {};
        if (afterGrant === 'popup closed') {
          await page.bringToFront();
          await loaded.cdp.send(
            'Extensions.triggerAction' as never,
            {
              id: loaded.id,
              targetId: await tabOf(loaded.cdp, SITE),
            } as never,
          );
          await waitForTarget(loaded.cdp, '/popup.html');
          await new Promise((resolve) => setTimeout(resolve, 500));
          const find = () =>
            over
              .contexts()
              .flatMap((context) => context.pages())
              .find((each) => each.url().endsWith('/popup.html') && !each.isClosed());
          reopened.seenByTheOpenConnection = find() !== undefined;
          // A popup that opens after the connection: a new connection lists it.
          await over.close();
          over = await chromium.connectOverCDP(endpoint);
          reopened.seenByANewConnection = find() !== undefined;
          again = find() as Page;
        }
        await again.getByRole('button', { name: 'Ask for the site' }).click();
        await new Promise((resolve) => setTimeout(resolve, 500));
        const clickAfterGrant = await state(again);
        await again.screenshot({ path: path.join(out, 'chromium-popup-as-page.png') });

        return {
          measure: 'permission: a pending request in the real popup, then the grant',
          ok: clickAfterGrant === 'granted',
          facts: {
            popupIsAPage: true,
            stateAfterRealClick: afterClick,
            stateAfterGrant: afterGrant,
            containsAfterGrant: await contains(),
            reopened,
            stateOfAClickAfterTheGrant: clickAfterGrant,
            capture: 'chromium-popup-as-page.png',
          },
        };
      } finally {
        await over.close().catch(() => undefined);
      }
    } finally {
      await close(loaded);
    }
  });
} finally {
  await site.stop();
}
