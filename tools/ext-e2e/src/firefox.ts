import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { firefox } from '@playwright/test';
import { type CopyOptions, type Manifest, copyExtension, readManifest } from './launch.ts';

/**
 * The extension in Firefox, through WebDriver BiDi (FRU-766).
 *
 * Playwright drives its Firefox through its own protocol, which has no call for an extension. This
 * driver starts the same binary and speaks BiDi to it with Node's `WebSocket`: it installs the copy,
 * opens the pages of the extension at `moz-extension://`, clicks with the input of the browser and
 * captures. Measured on Firefox 159 (Playwright 1.65.1): see « Firefox through WebDriver BiDi » in
 * `docs/decisions/dev-loop.md`.
 *
 * The names follow the `Ext` of Chromium where Firefox allows it. A page is a `FirefoxPage`, not a
 * Playwright `Page`. A call that Firefox does not allow throws an error that says so.
 */

export type FirefoxLaunchOptions = CopyOptions & {
  headless?: boolean;
  /** The folder that holds the profile: the temporary folder of the system by default. */
  profileParent?: string;
  /** The size of each page the driver opens. */
  viewport?: { width: number; height: number };
  /** More preferences of the profile, written to its `user.js`. */
  prefs?: Record<string, string | number | boolean>;
  /** The Firefox to start: the one of `@playwright/test` by default. */
  binary?: string;
};

export type FirefoxPage = {
  /** The id of the browsing context of BiDi. */
  readonly context: string;
  /** The address the page shows, as the last navigation of the driver left it. */
  url(): string;
  goto(url: string): Promise<void>;
  /**
   * A real click in the middle of the first element that matches `selector`, through
   * `input.performActions`. The page receives it as an input of the person: a handler that needs a
   * gesture (`permissions.request`) runs. It waits `timeout` ms for the element: 5 s by default.
   */
  click(selector: string, options?: { timeout?: number }): Promise<void>;
  /** The text of the first element that matches `selector`, or `null` when none matches. */
  textContent(selector: string): Promise<string | null>;
  /**
   * Runs `run` in the page, as `page.evaluate` of Playwright does. `arg` and the answer go through
   * `JSON`: a value that JSON cannot hold does not come back.
   */
  evaluate<R, A = undefined>(run: (arg: A) => R | Promise<R>, arg?: A): Promise<R>;
  /** A PNG of the viewport, through `browsingContext.captureScreenshot`; written to `path` too. */
  screenshot(options?: { path?: string }): Promise<Buffer>;
  close(): Promise<void>;
};

export type FirefoxExt = {
  /** The version of Firefox, as `session.new` gives it. */
  version: string;
  /** The id of the extension (`browser_specific_settings.gecko.id`). */
  id: string;
  /** The address of the extension: `moz-extension://<uuid>`. The driver chooses the uuid. */
  origin: string;
  /** The folder of the copy, and its manifest. */
  directory: string;
  manifest: Manifest;
  /** The folder of the profile, removed by `close()`. */
  profile: string;
  /** A new tab behind the active one, at `url` when given. */
  newPage(url?: string): Promise<FirefoxPage>;
  /** The page `file` of the extension (`sidebar.html`), in a new tab. */
  page(file: string): Promise<FirefoxPage>;
  /**
   * The popup page in a tab, with no `activeTab`: `kind` is always `tab`. BiDi has no call that
   * clicks the icon of an extension, so `via: 'opened'` throws. `on` is accepted for the same calls
   * as Chromium; the tab opens behind the active one.
   */
  popup(options?: { on?: FirefoxPage; via?: 'action' | 'opened' | 'tab' }): Promise<{ page: FirefoxPage; kind: 'tab' }>;
  /** The options page of the manifest, in a new tab. */
  options(): Promise<FirefoxPage>;
  /** Not in Firefox: these calls throw, and the error says what to do instead. */
  sidePanel(): Promise<never>;
  badge(): Promise<never>;
  grant(): Promise<never>;
  revoke(): Promise<never>;
  stopWorker(): Promise<never>;
  wakeWorker(): Promise<never>;
  restartWorker(): Promise<never>;
  fireAlarm(): Promise<never>;
  storage: { local: NotInFirefox; session: NotInFirefox };
  /** Closes Firefox and removes the profile. The copy stays, for the report of the run. */
  close(): Promise<void>;
};

/** A storage area of Chromium, whose calls throw in Firefox. */
export type NotInFirefox = { get(): Promise<never>; set(): Promise<never>; clear(): Promise<never> };

/** How long Firefox may take to print the address of BiDi. */
const STARTS_WITHIN = 30_000;
/** How long one command of BiDi may take. */
const ANSWERS_WITHIN = 15_000;
/** How long `click` waits for its element, by default. */
const ELEMENT_WITHIN = 5_000;

type Message = { id?: number; result?: unknown; error?: string; message?: string };

/** A client of WebDriver BiDi, on Node's `WebSocket`. */
class Bidi {
  private next = 1;
  private readonly waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  private readonly socket: WebSocket;

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data)) as Message;
      const waiter = message.id === undefined ? undefined : this.waiting.get(message.id);
      if (message.id === undefined || waiter === undefined) return;
      this.waiting.delete(message.id);
      if (message.error === undefined) waiter.resolve(message.result);
      else waiter.reject(new Error(`${message.error}: ${message.message}`));
    });
    socket.addEventListener('close', () => {
      for (const waiter of this.waiting.values()) waiter.reject(new Error('the connection to Firefox closed'));
      this.waiting.clear();
    });
  }

  static async connect(url: string): Promise<Bidi> {
    const socket = new WebSocket(url);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', () => reject(new Error(`no WebDriver BiDi at ${url}`)), { once: true });
    });

    return new Bidi(socket);
  }

  send<T>(method: string, params: object = {}): Promise<T> {
    const id = this.next;
    this.next += 1;
    this.socket.send(JSON.stringify({ id, method, params }));

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error(`${method}: Firefox gave no answer in ${ANSWERS_WITHIN / 1000} s`));
      }, ANSWERS_WITHIN);
      timer.unref();
      this.waiting.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value as T);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(new Error(`${method}: ${error.message}`));
        },
      });
    });
  }

  close(): void {
    this.socket.close();
  }
}

/** Throws: Firefox does not allow `call`. */
function notInFirefox(call: string, instead: string): () => Promise<never> {
  return () => Promise.reject(new Error(`${call} is not in Firefox: ${instead}`));
}

/** The answer of `script.callFunction`, as JSON: see `FirefoxPage.evaluate`. */
type Evaluated = { type: 'success' | 'exception'; result?: { value?: string }; exceptionDetails?: { text?: string } };

function pageOf(bidi: Bidi, context: string): FirefoxPage {
  let address = 'about:blank';

  const evaluate = async <R, A>(run: (arg: A) => R | Promise<R>, arg?: A): Promise<R> => {
    const answer = await bidi.send<Evaluated>('script.callFunction', {
      functionDeclaration: `async (json) => { const value = await (${run.toString()})(json === undefined ? undefined : JSON.parse(json)); return value === undefined ? undefined : JSON.stringify(value); }`,
      arguments: arg === undefined ? [{ type: 'undefined' }] : [{ type: 'string', value: JSON.stringify(arg) }],
      target: { context },
      awaitPromise: true,
      resultOwnership: 'none',
    });
    if (answer.type === 'exception') throw new Error(`evaluate in ${address}: ${answer.exceptionDetails?.text}`);
    const json = answer.result?.value;

    return (json === undefined ? undefined : JSON.parse(json)) as R;
  };

  return {
    context,
    url: () => address,
    goto: async (url) => {
      const answer = await bidi.send<{ url: string }>('browsingContext.navigate', { context, url, wait: 'complete' });
      address = answer.url;
    },
    click: async (selector, { timeout = ELEMENT_WITHIN } = {}) => {
      const deadline = Date.now() + timeout;
      let point: { x: number; y: number } | null = null;
      while (point === null) {
        point = await evaluate((css: string) => {
          const element = document.querySelector(css);
          if (element === null) return null;
          element.scrollIntoView({ block: 'center', inline: 'center' });
          const box = element.getBoundingClientRect();

          return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
        }, selector);
        if (point === null && Date.now() > deadline) {
          throw new Error(`click: no element matches ${selector} in ${address} after ${timeout} ms`);
        }
        if (point === null) await new Promise((resolve) => setTimeout(resolve, 100));
      }
      await bidi.send('input.performActions', {
        context,
        actions: [
          {
            type: 'pointer',
            id: 'mouse',
            parameters: { pointerType: 'mouse' },
            actions: [
              { type: 'pointerMove', x: point.x, y: point.y },
              { type: 'pointerDown', button: 0 },
              { type: 'pointerUp', button: 0 },
            ],
          },
        ],
      });
      await bidi.send('input.releaseActions', { context });
    },
    textContent: (selector) => evaluate((css: string) => document.querySelector(css)?.textContent ?? null, selector),
    evaluate,
    screenshot: async (options) => {
      const { data } = await bidi.send<{ data: string }>('browsingContext.captureScreenshot', { context });
      const png = Buffer.from(data, 'base64');
      if (options?.path !== undefined) {
        fs.mkdirSync(path.dirname(options.path), { recursive: true });
        fs.writeFileSync(options.path, png);
      }

      return png;
    },
    close: () => bidi.send('browsingContext.close', { context }),
  };
}

/** Starts Firefox on `profile` and answers the process and the address of BiDi it printed. */
async function start(
  binary: string,
  profile: string,
  headless: boolean,
): Promise<{ child: ChildProcess; url: string }> {
  if (!fs.existsSync(binary)) {
    throw new Error(`no Firefox at ${binary}: run \`pnpm exec playwright install firefox\``);
  }
  const child = spawn(
    binary,
    [...(headless ? ['-headless'] : []), '-no-remote', '-profile', profile, '--remote-debugging-port', '0'],
    {
      stdio: ['ignore', 'ignore', 'pipe'],
      // Firefox 159 opens a page of an extension to BiDi only with this variable. The flag
      // `-remote-allow-system-access` of Firefox 157 is not enough there (measured, FRU-766).
      env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' },
    },
  );
  let printed = '';
  const url = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      // The caller never gets this process: it stops here, or it outlives the test.
      child.kill('SIGKILL');
      reject(new Error(`Firefox printed no BiDi address in ${STARTS_WITHIN / 1000} s:\n${printed.slice(-2000)}`));
    }, STARTS_WITHIN);
    child.stderr?.on('data', (chunk: Buffer) => {
      printed += chunk.toString();
      const listening = /WebDriver BiDi listening on (ws:\/\/\S+)/.exec(printed);
      if (listening !== null) {
        clearTimeout(timer);
        resolve(listening[1] as string);
      }
    });
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Firefox exited with ${code} before BiDi listened:\n${printed.slice(-2000)}`));
    });
  });
  // The pipe stays read, or a Firefox that writes much would block on it.
  child.stderr?.resume();

  return { child, url };
}

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), 5_000);
  await exited;
  clearTimeout(timer);
}

function userJs(prefs: Record<string, string | number | boolean>): string {
  return Object.entries(prefs)
    .map(([name, value]) => `user_pref(${JSON.stringify(name)}, ${JSON.stringify(value)});`)
    .join('\n');
}

/** Loads a copy of `options.from` into a new Firefox, with a new profile, through WebDriver BiDi. */
export async function launchFirefox(options: FirefoxLaunchOptions): Promise<FirefoxExt> {
  const directory = copyExtension(options);
  const manifest = readManifest(directory);
  const gecko = (manifest.browser_specific_settings as { gecko?: { id?: string } } | undefined)?.gecko;
  if (gecko?.id === undefined) {
    throw new Error(
      `${options.from} has no browser_specific_settings.gecko.id: build the extension for Firefox (\`wxt build -b firefox\`).`,
    );
  }
  const id = gecko.id;
  // Firefox gives each extension a random uuid for its address. The preference fixes it.
  const uuid = randomUUID();
  const origin = `moz-extension://${uuid}`;
  const profile = fs.mkdtempSync(path.join(options.profileParent ?? os.tmpdir(), 'ext-e2e-firefox-'));
  let child: ChildProcess | undefined;
  let bidi: Bidi | undefined;
  const close = async (): Promise<void> => {
    if (bidi !== undefined) {
      await bidi.send('session.end').catch(() => undefined);
      bidi.close();
    }
    try {
      if (child !== undefined) await stop(child);
    } finally {
      // The profile can hold the tokens of a session: it goes even when the stop throws.
      fs.rmSync(profile, { recursive: true, force: true });
    }
  };

  try {
    // In the `try`: a write that fails still removes the profile.
    fs.writeFileSync(
      path.join(profile, 'user.js'),
      `${userJs({
        'extensions.webextensions.uuids': JSON.stringify({ [id]: uuid }),
        // A host that the extension asks for after a real click is given with no prompt: BiDi cannot
        // answer the prompt (measured, FRU-766).
        'extensions.webextOptionalPermissionPrompts': false,
        ...options.prefs,
      })}\n`,
    );
    const started = await start(options.binary ?? firefox.executablePath(), profile, options.headless ?? true);
    child = started.child;
    const client = await Bidi.connect(`${started.url}/session`);
    bidi = client;
    const session = await client.send<{ capabilities: { browserVersion: string } }>('session.new', {
      capabilities: {},
    });
    const installed = await client.send<{ extension: string }>('webExtension.install', {
      extensionData: { type: 'path', path: directory },
    });
    if (installed.extension !== id) throw new Error(`Firefox installed ${installed.extension}, not ${id}`);

    const newPage = async (url?: string): Promise<FirefoxPage> => {
      // Measured: without `background`, `browsingContext.create` gives no answer in headless Firefox.
      const { context } = await client.send<{ context: string }>('browsingContext.create', {
        type: 'tab',
        background: true,
      });
      const page = pageOf(client, context);
      if (options.viewport !== undefined) {
        await client.send('browsingContext.setViewport', { context, viewport: options.viewport });
      }
      if (url !== undefined) await page.goto(url);

      return page;
    };
    const pageAt = (file: string) => newPage(`${origin}/${file.replace(/^\//, '')}`);
    const unsupportedStorage = (area: string): NotInFirefox => {
      const call = notInFirefox(`ext.storage.${area}`, 'read it from a page of the extension with page.evaluate().');

      return { get: call, set: call, clear: call };
    };

    return {
      version: session.capabilities.browserVersion,
      id,
      origin,
      directory,
      manifest,
      profile,
      newPage,
      page: pageAt,
      popup: async ({ via } = {}) => {
        if (via === 'opened') {
          throw new Error("popup({ via: 'opened' }) is not in Firefox: BiDi does not reach the real popup.");
        }
        const popup = (manifest.action as { default_popup?: string } | undefined)?.default_popup;
        if (popup === undefined) throw new Error('the manifest declares no action.default_popup');

        return { page: await pageAt(popup), kind: 'tab' };
      },
      options: () => {
        const page = manifest.options_ui?.page ?? manifest.options_page;
        if (page === undefined) {
          return Promise.reject(new Error('the manifest declares no options_ui.page and no options_page'));
        }

        return pageAt(page);
      },
      sidePanel: notInFirefox(
        'ext.sidePanel()',
        "BiDi does not reach the sidebar of Firefox. Open its page in a tab with ext.page('<sidebar_action.default_panel>').",
      ),
      badge: notInFirefox('ext.badge()', 'BiDi does not reach the toolbar.'),
      grant: notInFirefox(
        'ext.grant()',
        'put the host in the copy (hosts), or click what calls permissions.request: the driver gives it with no prompt.',
      ),
      revoke: notInFirefox('ext.revoke()', 'BiDi has no call for the permissions of an extension.'),
      stopWorker: notInFirefox('ext.stopWorker()', 'Firefox runs an event page, not a service worker.'),
      wakeWorker: notInFirefox('ext.wakeWorker()', 'Firefox runs an event page, not a service worker.'),
      restartWorker: notInFirefox('ext.restartWorker()', 'Firefox runs an event page, not a service worker.'),
      fireAlarm: notInFirefox('ext.fireAlarm()', 'BiDi has no call for the alarms of an extension.'),
      storage: { local: unsupportedStorage('local'), session: unsupportedStorage('session') },
      close,
    };
  } catch (error) {
    // The error of the setup is the one to report, not one of the close.
    await close().catch(() => undefined);
    throw error;
  }
}
