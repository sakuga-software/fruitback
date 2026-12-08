import { test as base } from '@playwright/test';
import { type FirefoxExt, launchFirefox } from './firefox.ts';
import { type Ext, launch } from './launch.ts';

/**
 * The e2e tool of the extensions (FRU-740, FRU-762): a Playwright fixture `ext`.
 *
 *   import { test, expect } from '<path>/tools/ext-e2e/src/index.ts';
 *   test.use({ extPath: 'dist/chrome-mv3', extHosts: ['http://localhost:4000/*'] });
 *   test('…', async ({ ext }) => { const { page, kind } = await ext.popup({ on: site }); … });
 *
 * Each test gets a new profile and a new copy of the extension. The site, the person and the
 * servers come from the spec: the tool names none.
 *
 * `extFirefox` is the same extension in Firefox, through WebDriver BiDi (FRU-766): give `extPath` the
 * build for Firefox. It reads `extPath`, `extHosts`, `extPermissions`, `headless` and `viewport`.
 */

export { expect } from '@playwright/test';
export {
  type CopyOptions,
  type Ext,
  type LaunchOptions,
  type Manifest,
  copyExtension,
  extensionIdOf,
  launch,
} from './launch.ts';
export {
  type FirefoxExt,
  type FirefoxLaunchOptions,
  type FirefoxPage,
  type NotInFirefox,
  launchFirefox,
} from './firefox.ts';
export { type Popup, type StorageArea, popupInTab } from './surfaces.ts';

export type ExtOptions = {
  /** The unpacked extension, as its build writes it. Required. */
  extPath: string;
  /** Match patterns the copy holds in `host_permissions`, granted at load. */
  extHosts: string[];
  /** More permissions of the copy. A host goes to `host_permissions`. */
  extPermissions: string[];
  /** More unpacked extensions loaded beside the copy, as they are. */
  extAlongside: string[];
  /** The page the extension opens at its install, as a path in the extension, or `undefined`. */
  extWelcomePage: string | undefined;
  /** The welcome page stays open. */
  extKeepWelcomePage: boolean;
  /** The refusal: every host of the copy withheld at launch; `ext.grant()` gives one back. */
  extRefuseHosts: boolean;
  /** More flags for Chromium. */
  extArgs: string[];
};

export const test = base.extend<{ ext: Ext; extFirefox: FirefoxExt } & ExtOptions>({
  extPath: ['', { option: true }],
  extHosts: [[], { option: true }],
  extPermissions: [[], { option: true }],
  extAlongside: [[], { option: true }],
  extWelcomePage: [undefined, { option: true }],
  extKeepWelcomePage: [false, { option: true }],
  extRefuseHosts: [false, { option: true }],
  extArgs: [[], { option: true }],
  ext: async (
    {
      extPath,
      extHosts,
      extPermissions,
      extAlongside,
      extWelcomePage,
      extKeepWelcomePage,
      extRefuseHosts,
      extArgs,
      baseURL,
      locale,
      viewport,
      headless,
    },
    use,
    testInfo,
  ) => {
    if (extPath === '') throw new Error('set extPath: test.use({ extPath: <the unpacked extension> })');
    const ext = await launch({
      from: extPath,
      to: testInfo.outputPath('extension'),
      hosts: extHosts,
      permissions: extPermissions,
      alongside: extAlongside,
      welcomePage: extWelcomePage,
      keepWelcomePage: extKeepWelcomePage,
      refuseHosts: extRefuseHosts,
      args: extArgs,
      headless,
      context: { baseURL, locale, viewport },
    });
    try {
      await use(ext);
    } finally {
      await ext.close();
    }
  },
  extFirefox: async (
    { extPath, extHosts, extPermissions, extAlongside, extWelcomePage, extRefuseHosts, extArgs, headless, viewport },
    use,
    testInfo,
  ) => {
    if (extPath === '') throw new Error('set extPath: test.use({ extPath: <the unpacked extension for Firefox> })');
    // The options that only Chromium knows: a spec that sets one wants something Firefox does not do.
    const chromiumOnly = Object.entries({ extAlongside, extWelcomePage, extRefuseHosts, extArgs })
      .filter(([, value]) => value !== undefined && value !== false && !(Array.isArray(value) && value.length === 0))
      .map(([name]) => name);
    if (chromiumOnly.length > 0) throw new Error(`extFirefox does not read ${chromiumOnly.join(', ')}: Chromium only`);
    const ext = await launchFirefox({
      from: extPath,
      to: testInfo.outputPath('extension-firefox'),
      hosts: extHosts,
      permissions: extPermissions,
      headless,
      viewport: viewport ?? undefined,
    });
    try {
      await use(ext);
    } finally {
      await ext.close();
    }
  },
});
