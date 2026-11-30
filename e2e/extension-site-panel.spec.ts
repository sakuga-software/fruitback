import { type Page, expect } from '@playwright/test';
import {
  type LoadedExtension,
  addRule,
  mintPairing,
  mountTheSiteWidget,
  openBareSite,
  pairFromPopup,
  test,
} from './extension.ts';
import { WORKER_ORIGIN } from './pin.ts';

/**
 * The widget that a site embeds itself, in team mode, opens the side panel of the extension
 * (FRU-757), as the widget the extension mounts does (FRU-469, `extension-panel-button.spec.ts`).
 *
 * The site mounts it as `docs/install.md` says: on `fruitback:extension`, with the transport and the
 * `openSidebar` of `window.fruitbackExtension` (`mountTheSiteWidget`). The same request crosses the
 * same bridge, so the same guards hold: a gesture of the person, and the list of the page when the
 * panel is refused or silent for 3 s.
 */

declare const chrome: {
  runtime: { getContexts(filter: { contextTypes: string[] }): Promise<{ documentUrl?: string }[]> };
};

const REVIEWER = 'E2E Site Panel';
const SHOW_EVERY_NOTE = /Show every note in a sidebar/;
const LIST = 'Notes on this page';

/** The side panels open in the browser, by the address of their page. */
function panelsOf(extension: LoadedExtension): () => Promise<(string | undefined)[]> {
  return () =>
    extension.worker.evaluate(async () =>
      (await chrome.runtime.getContexts({ contextTypes: ['SIDE_PANEL'] })).map((context) => context.documentUrl),
    );
}

/** A site in team mode, with its own widget mounted and a paired reviewer. */
async function teamSite(extension: LoadedExtension, testCase: string): Promise<Page> {
  await addRule(extension, { mode: 'team', endpoint: WORKER_ORIGIN });
  const page = await extension.context.newPage();
  await openBareSite(page, testCase);
  await mountTheSiteWidget(page, WORKER_ORIGIN);
  await pairFromPopup(extension, page, (await mintPairing(REVIEWER, WORKER_ORIGIN)).code, REVIEWER);
  await page.bringToFront();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Nos formules' })).toBeVisible();
  await mountTheSiteWidget(page, WORKER_ORIGIN);
  await expect(page.locator('[data-fruitback-host-launch]')).toBeVisible();

  return page;
}

test('the button of the widget a team-mode site embeds opens the side panel, in a gesture only (FRU-757)', async ({
  extension,
}) => {
  test.slow();
  const page = await teamSite(extension, 'ext-site-panel');
  const panels = panelsOf(extension);
  expect(await panels()).toEqual([]);

  // A script of the site calls it with no gesture of the person: nothing opens.
  // WARNING: `evaluate` of Playwright runs as a gesture of the person. The call goes from a timer,
  // after the activation of that gesture expired (5 s in Chromium), and the page reads that it did.
  const fromTimer = await page.evaluate(
    () =>
      new Promise<{ active: boolean; opened: boolean | 'absent' }>((resolve) => {
        setTimeout(() => {
          const active = navigator.userActivation.isActive;
          const open = (window as { fruitbackExtension?: { openSidebar?: () => Promise<boolean> } }).fruitbackExtension
            ?.openSidebar;
          if (open === undefined) {
            resolve({ active, opened: 'absent' });

            return;
          }
          void open().then((opened) => resolve({ active, opened }));
        }, 6_000);
      }),
  );
  expect(fromTimer).toEqual({ active: false, opened: false });
  expect(await panels()).toEqual([]);

  // The click of the person on the button of the dock.
  await page.getByRole('button', { name: SHOW_EVERY_NOTE }).click();
  await expect.poll(panels).toEqual([`chrome-extension://${extension.id}/sidepanel.html`]);
  // The panel shows the notes: the list of the page stays closed.
  await expect(page.getByRole('dialog', { name: LIST })).toBeHidden();
});

test('the widget a team-mode site embeds opens its own list when the panel is refused or silent (FRU-757)', async ({
  extension,
}) => {
  test.slow();
  const page = await teamSite(extension, 'ext-site-panel-refused');
  const panels = panelsOf(extension);
  const list = page.getByRole('dialog', { name: LIST });
  const button = page.getByRole('button', { name: SHOW_EVERY_NOTE });

  // Refused: a browser that opens no panel from this request.
  await extension.worker.evaluate(() => {
    const scope = globalThis as unknown as Record<string, { sidePanel?: { open: unknown } } | undefined>;
    for (const name of ['chrome', 'browser']) {
      const api = scope[name]?.sidePanel;
      if (api !== undefined) api.open = () => Promise.reject(new Error('no panel in this browser'));
    }
  });
  await button.click();
  await expect(list).toBeVisible();
  expect(await panels()).toEqual([]);
  // The list covers the dock: the person closes it from its head.
  await list.getByRole('button', { name: 'Close the sidebar' }).click();
  await expect(list).toBeHidden();

  // Silent: the browser never answers. The widget opens its list after 3 s.
  await extension.worker.evaluate(() => {
    const scope = globalThis as unknown as Record<string, { sidePanel?: { open: unknown } } | undefined>;
    for (const name of ['chrome', 'browser']) {
      const api = scope[name]?.sidePanel;
      if (api !== undefined) api.open = () => new Promise<void>(() => undefined);
    }
  });
  const clickedAt = Date.now();
  await button.click();
  await expect(list).toBeVisible({ timeout: 10_000 });
  expect(Date.now() - clickedAt).toBeGreaterThanOrEqual(2_900);
  expect(await panels()).toEqual([]);
});

test('without the extension, the button of the widget a site embeds opens the list of the page (FRU-757)', async ({
  page,
}) => {
  await openBareSite(page, 'site-panel-no-extension');
  await page.addScriptTag({ path: 'packages/widget/dist/fruitback.iife.js' });
  // A site that mounts its widget for everyone, and passes the panel only when the extension is there.
  const hadExtension = await page.evaluate((endpoint) => {
    const scope = globalThis as unknown as {
      Fruitback: { init(options: Record<string, unknown>): unknown };
      fruitbackExtension?: { openSidebar?: () => Promise<boolean> };
    };
    const openSidebar = scope.fruitbackExtension?.openSidebar;
    scope.Fruitback.init({
      endpoint,
      clientId: 'playground',
      ...(openSidebar === undefined ? {} : { openSidebar }),
    });

    return scope.fruitbackExtension !== undefined;
  }, WORKER_ORIGIN);
  expect(hadExtension).toBe(false);

  await page.getByRole('button', { name: SHOW_EVERY_NOTE }).click();
  await expect(page.getByRole('dialog', { name: LIST })).toBeVisible();
});
