import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type Browser, type BrowserContext, type Page, type Worker, chromium, expect } from '@playwright/test';
import { grant, refuseAll, revoke } from './access.ts';
import { fireAlarm, stopWorker, wakeWorker } from './lifecycle.ts';
import {
  type Popup,
  type StorageArea,
  badgeOf,
  openOptions,
  openPopup,
  openSidePanel,
  storageArea,
} from './surfaces.ts';

/**
 * Loads an unpacked extension into a Chromium of its own, with a new profile (FRU-762).
 *
 * The tool names no extension and no site: the spec gives the build, the hosts and the flags. See
 * « The e2e tool of the extensions » in `docs/decisions/dev-loop.md` for the measures behind it.
 */

/** The manifest of an extension, as far as the tool reads it. */
export type Manifest = {
  key?: string;
  host_permissions?: string[];
  permissions?: string[];
  action?: { default_popup?: string };
  side_panel?: { default_path?: string };
  options_ui?: { page?: string };
  options_page?: string;
  background?: { service_worker?: string };
  [field: string]: unknown;
};

export type CopyOptions = {
  /** The unpacked extension, as its build writes it. It is never changed. */
  from: string;
  /** The folder of the copy. Chromium derives the id of the extension from its path. */
  to: string;
  /** Match patterns added to `host_permissions` of the copy: granted at load, with no prompt. */
  hosts?: string[];
  /**
   * Permissions added to the copy. A host (`<all_urls>`, or a pattern with a scheme) goes to
   * `host_permissions`, as MV3 wants it.
   */
  permissions?: string[];
};

/**
 * A copy of the extension whose manifest holds the hosts and the permissions of the spec.
 *
 * A browser asks the person before it grants a host at run time, and automation cannot answer the
 * prompt. A host in the manifest is granted at load. Only the copy changes: the build stays as it
 * ships. Answers the folder of the copy.
 */
export function copyExtension(options: CopyOptions): string {
  const manifestPath = path.join(options.to, 'manifest.json');
  if (!fs.existsSync(path.join(options.from, 'manifest.json'))) {
    throw new Error(`${options.from} holds no manifest.json: build the extension first.`);
  }
  fs.cpSync(options.from, options.to, { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Manifest;
  const extra = options.permissions ?? [];
  const hosts = [...(options.hosts ?? []), ...extra.filter(isHost)];
  const others = extra.filter((each) => !isHost(each));
  if (hosts.length > 0) manifest.host_permissions = [...(manifest.host_permissions ?? []), ...hosts];
  if (others.length > 0) manifest.permissions = [...(manifest.permissions ?? []), ...others];
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));

  return options.to;
}

function isHost(permission: string): boolean {
  return permission === '<all_urls>' || permission.includes('://');
}

/**
 * The id Chromium gives an unpacked extension: the first 32 hex digits of the SHA-256 of its `key`,
 * or of its absolute path when it has none, each digit written `a` to `p`.
 */
export function extensionIdOf(directory: string): string {
  const manifest = readManifest(directory);
  const source = manifest.key === undefined ? fs.realpathSync(directory) : Buffer.from(manifest.key, 'base64');
  const digest = createHash('sha256').update(source).digest('hex').slice(0, 32);

  return [...digest].map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 16))).join('');
}

export function readManifest(directory: string): Manifest {
  return JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8')) as Manifest;
}

export type LaunchOptions = CopyOptions & {
  /** More unpacked extensions loaded beside the copy, as they are. */
  alongside?: string[];
  /**
   * The page the extension opens at its install, as a path in the extension (`welcome.html`). The
   * launch waits for it, then closes it: a page that opens late would take the place of the active
   * tab under a spec. `undefined` when the extension opens none.
   */
  welcomePage?: string;
  /** The welcome page stays open, for a spec that reads it. */
  keepWelcomePage?: boolean;
  /**
   * The refusal: every host of `host_permissions` withheld at launch, as a person who sets « On
   * click » in « Site access ». The hosts stay declared, so `grant()` gives one back.
   */
  refuseHosts?: boolean;
  /** More flags for Chromium. */
  args?: string[];
  headless?: boolean;
  /**
   * The folder that holds the profile: the temporary folder of the system by default, not the output
   * of the test, which a runner may upload while a profile can hold the tokens of a session.
   */
  profileParent?: string;
  /** Options of the persistent context: `baseURL`, `locale`, `viewport`… */
  context?: Omit<NonNullable<Parameters<typeof chromium.launchPersistentContext>[1]>, 'args' | 'channel' | 'headless'>;
};

export type Ext = {
  context: BrowserContext;
  /**
   * The service worker of the copy: after `wakeWorker()`, it answers from the new worker. Read
   * `ext.worker` at each use: a `worker` taken out of `ext` keeps the object of that moment.
   */
  readonly worker: Worker;
  id: string;
  /** The folder of the copy, and its manifest. */
  directory: string;
  manifest: Manifest;
  /** The folder of the profile, removed by `close()`. */
  profile: string;
  /**
   * The popup for the tab of `on`. `via: 'action'` (the default) is the click on the icon, through
   * `Extensions.triggerAction`: the real popup, with `activeTab`. A Chromium without that call
   * gives the popup in a tab behind the site, with no `activeTab`; so does `via: 'tab'`.
   * `via: 'opened'` takes the real popup that the extension opened itself (`action.openPopup`), and
   * opens nothing. `kind` says which one the spec got.
   */
  popup(options: { on: Page; via?: Popup['kind'] }): Promise<Popup>;
  /**
   * The real side panel of the window of `on`, as a `Page` of a second connection: not in
   * `context.pages()`, and the routes of `context` do not apply to it. With no `open`, the panel the
   * spec opened through the extension, waited for. `open: true` opens it by the click on the icon.
   */
  sidePanel(options: { on: Page; open?: boolean }): Promise<Page>;
  /** The options page, in a tab of its own. */
  options(): Promise<Page>;
  /** The storage areas of the extension, read and written through CDP, not through its code. */
  storage: { local: StorageArea; session: StorageArea };
  /** The text of the badge on the tab of `on`. The copy must hold the host of that tab. */
  badge(options: { on: Page }): Promise<string>;
  /**
   * Gives the extension these hosts, as « Site access » of `chrome://extensions` does, and waits
   * until `permissions.contains` says so. Each one must be a pattern of the copy's
   * `host_permissions`, as written there: any other throws, with its name.
   */
  grant(hosts: string[]): Promise<void>;
  /** Withholds these hosts, the same way, and waits until `permissions.contains` says so. */
  revoke(hosts: string[]): Promise<void>;
  /**
   * Stops the service worker, as the browser does when it is idle: its target goes, and what it
   * held in memory with it. `worker` answers nothing until the next wake.
   */
  stopWorker(): Promise<void>;
  /** Starts the service worker again, as an event does: its script runs from the top. */
  wakeWorker(): Promise<void>;
  /** `stopWorker()`, then `wakeWorker()`. */
  restartWorker(): Promise<void>;
  /**
   * Fires the alarm `name` now, with no wait for its time: `alarms.onAlarm` runs. Its next time is
   * one period after now. Throws when no alarm has that name.
   */
  fireAlarm(name: string): Promise<void>;
  /** Closes the browser and removes the profile. The copy stays, for the report of the run. */
  close(): Promise<void>;
};

/** How long the service worker of the copy may take to be activated, once it is listed. */
const STARTS_WITHIN = 10_000;

/**
 * Waits until the service worker is `activated`: its script ran, and its `install` and `activate`
 * events are done.
 *
 * Playwright lists a worker when its target exists, before Chromium runs its script. Measured
 * (FRU-778): the script started up to 119 ms after the worker was listed. Until the script runs,
 * the extension has no listener, and the browser drops the events of the first steps of a spec, for
 * example the `tabs.onUpdated` of its first page. The listeners the script adds later are only for
 * the events after them.
 */
async function activated(worker: Worker, id: string): Promise<void> {
  const state = await worker.evaluate(
    (within) =>
      new Promise<string>((resolve) => {
        const own = (
          globalThis as unknown as {
            serviceWorker: { state: string; addEventListener(type: 'statechange', listener: () => void): void };
          }
        ).serviceWorker;
        const settle = () => {
          if (own.state === 'activated' || own.state === 'redundant') resolve(own.state);
        };
        own.addEventListener('statechange', settle);
        settle();
        setTimeout(() => resolve(own.state), within);
      }),
    STARTS_WITHIN,
  );
  if (state !== 'activated') {
    throw new Error(`the service worker of ${id} is ${state} after ${STARTS_WITHIN} ms, not activated`);
  }
}

/** Loads a copy of `options.from` into a new Chromium, with a new profile. */
export async function launch(options: LaunchOptions): Promise<Ext> {
  const directory = copyExtension(options);
  const manifest = readManifest(directory);
  if (manifest.background?.service_worker === undefined) {
    throw new Error(`${options.from} has no background.service_worker: the tool drives an MV3 extension through it.`);
  }
  const id = extensionIdOf(directory);
  const loaded = [directory, ...(options.alongside ?? [])].join(',');
  const profile = fs.mkdtempSync(path.join(options.profileParent ?? os.tmpdir(), 'ext-e2e-profile-'));
  const removeProfile = () => fs.rmSync(profile, { recursive: true, force: true });
  const context = await chromium
    .launchPersistentContext(profile, {
      ...options.context,
      // The full Chromium in its new headless mode: the headless shell loads no extension.
      channel: 'chromium',
      headless: options.headless ?? true,
      args: [
        `--disable-extensions-except=${loaded}`,
        `--load-extension=${loaded}`,
        // The port of a second connection, which hands the popup over as a `Page`. Chromium writes
        // the port it chose in `DevToolsActivePort` of the profile.
        '--remote-debugging-port=0',
        ...(options.args ?? []),
      ],
    })
    .catch((error: unknown) => {
      // A launch that fails leaves no profile behind.
      removeProfile();
      throw error;
    });
  const connections: Browser[] = [];
  const close = async (): Promise<void> => {
    for (const connection of connections) await connection.close().catch(() => undefined);
    try {
      await context.close();
    } finally {
      // The profile can hold the tokens of a session: it goes even when the close throws.
      removeProfile();
    }
  };

  try {
    const prefix = `chrome-extension://${id}/`;
    const workerOf = () => context.serviceWorkers().find((each) => each.url().startsWith(prefix));
    await expect
      .poll(workerOf, { timeout: 10_000 })
      .toBeDefined()
      .catch(() => {
        const seen = context.serviceWorkers().map((each) => each.url());
        throw new Error(`no service worker of ${id} in 10 s; the workers: ${seen.join(', ') || 'none'}`);
      });
    const worker = workerOf() as Worker;
    await activated(worker, id);
    if (options.welcomePage !== undefined) {
      const welcome = `${prefix}${options.welcomePage}`;
      await expect.poll(() => context.pages().some((page) => page.url() === welcome), { timeout: 10_000 }).toBe(true);
      if (!(options.keepWelcomePage ?? false)) {
        for (const page of context.pages().filter((each) => each.url() === welcome)) await page.close();
      }
    }
    const loadedExtension = { context, worker, id, profile, manifest, connections };
    if (options.refuseHosts ?? false) await refuseAll(loadedExtension);

    return {
      context,
      get worker() {
        return loadedExtension.worker;
      },
      id,
      directory,
      manifest,
      profile,
      popup: ({ on, via }) => openPopup(loadedExtension, on, via ?? 'action'),
      sidePanel: ({ on, open }) => openSidePanel(loadedExtension, on, open ?? false),
      options: () => openOptions(loadedExtension),
      storage: { local: storageArea(loadedExtension, 'local'), session: storageArea(loadedExtension, 'session') },
      badge: ({ on }) => badgeOf(loadedExtension, on),
      grant: (hosts) => grant(loadedExtension, hosts),
      revoke: (hosts) => revoke(loadedExtension, hosts),
      stopWorker: () => stopWorker(loadedExtension),
      wakeWorker: () => wakeWorker(loadedExtension),
      restartWorker: async () => {
        await stopWorker(loadedExtension);
        await wakeWorker(loadedExtension);
      },
      fireAlarm: (name) => fireAlarm(loadedExtension, name),
      close,
    };
  } catch (error) {
    // The error of the setup is the one to report, not one of the close.
    await close().catch(() => undefined);
    throw error;
  }
}
