import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { firefox } from '@playwright/test';
import { type Measure, report, serveSite, writeProbe } from './probe.ts';

/**
 * Step 1 of FRU-740, in Firefox: WebDriver BiDi `webExtension.install`, then the pages of the
 * extension and the host access, with a client of a few lines (Node's own WebSocket).
 *
 *   node tools/ext-e2e/spikes/firefox.ts <output folder> [port] [firefox binary]
 *
 * The default binary is the Firefox that the repository's Playwright installs. Playwright drives
 * it through its own protocol, which has no extension call, so this client talks BiDi to it.
 */

const out = path.resolve(process.argv[2] ?? 'ext-e2e-spikes');
const port = Number(process.argv[3] ?? 47431);
const binary = process.argv[4] ?? firefox.executablePath();
const BIDI_PORT = port + 1;
const ADDON_ID = 'probe@ext-e2e.test';
// Firefox gives each extension a random UUID for its address; this preference fixes it.
const UUID = '6f1e3c2a-5b4d-4e8f-9a1b-2c3d4e5f6a7b';
fs.mkdirSync(out, { recursive: true });

/**
 * `systemAccess`: the flag `-remote-allow-system-access` (Firefox 157) or the variable
 * `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1` (Firefox 159 asks for it: the flag alone is refused there).
 */
type Variant = { name: string; systemAccess: 'none' | 'flag' | 'variable'; noPrompt: boolean };

class Bidi {
  private next = 1;
  private readonly waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private readonly socket: WebSocket;
  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data)) as {
        id?: number;
        result?: unknown;
        error?: string;
        message?: string;
      };
      const waiter = message.id === undefined ? undefined : this.waiting.get(message.id);
      if (waiter === undefined) return;
      this.waiting.delete(message.id as number);
      if (message.error !== undefined) waiter.reject(new Error(`${message.error}: ${message.message}`));
      else waiter.resolve(message.result);
    });
  }

  static async connect(url: string): Promise<Bidi> {
    const socket = new WebSocket(url);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', () => reject(new Error(`no BiDi at ${url}`)), { once: true });
    });

    return new Bidi(socket);
  }

  send<T>(method: string, params: object = {}): Promise<T> {
    const id = this.next;
    this.next += 1;
    this.socket.send(JSON.stringify({ id, method, params }));

    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as (v: unknown) => void, reject });
      setTimeout(() => reject(new Error(`${method}: no answer in 15 s`)), 15_000).unref();
    });
  }

  close(): void {
    this.socket.close();
  }
}

async function start(variant: Variant, root: string): Promise<{ child: ChildProcess; bidi: Bidi; version: string }> {
  const profile = path.join(root, 'profile');
  fs.mkdirSync(profile, { recursive: true });
  const prefs = [
    `user_pref("extensions.webextensions.uuids", ${JSON.stringify(JSON.stringify({ [ADDON_ID]: UUID }))});`,
    ...(variant.noPrompt ? ['user_pref("extensions.webextOptionalPermissionPrompts", false);'] : []),
  ];
  fs.writeFileSync(path.join(profile, 'user.js'), `${prefs.join('\n')}\n`);
  const args = [
    '-headless',
    '-no-remote',
    '-profile',
    profile,
    '--remote-debugging-port',
    String(BIDI_PORT),
    ...(variant.systemAccess === 'flag' ? ['-remote-allow-system-access'] : []),
  ];
  const child = spawn(binary, args, {
    stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...process.env, ...(variant.systemAccess === 'variable' ? { MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' } : {}) },
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Firefox printed no BiDi address in 30 s')), 30_000);
    child.stderr?.on('data', (chunk: Buffer) => {
      if (chunk.toString().includes('WebDriver BiDi listening')) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.once('exit', (code) => reject(new Error(`Firefox exited with ${code}`)));
  });
  const bidi = await Bidi.connect(`ws://127.0.0.1:${BIDI_PORT}/session`);
  const session = await bidi.send<{ capabilities: { browserVersion: string } }>('session.new', { capabilities: {} });

  return { child, bidi, version: session.capabilities.browserVersion };
}

async function evaluate<T>(bidi: Bidi, context: string, expression: string, userActivation = false): Promise<T> {
  const answer = await bidi.send<{ type: string; result?: { value: T }; exceptionDetails?: { text: string } }>(
    'script.evaluate',
    { expression, target: { context }, awaitPromise: true, userActivation, resultOwnership: 'none' },
  );
  if (answer.type === 'exception') throw new Error(answer.exceptionDetails?.text ?? 'exception');

  return answer.result?.value as T;
}

/** A real click, through the input of the browser, in the middle of `selector`. */
async function click(bidi: Bidi, context: string, selector: string): Promise<void> {
  const box = await evaluate<{ type: string; value: [string, { value: number }][] }>(
    bidi,
    context,
    `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`,
  );
  const point = Object.fromEntries((box as unknown as [string, { value: number }][]).map(([k, v]) => [k, v.value]));
  await bidi.send('input.performActions', {
    context,
    actions: [
      {
        type: 'pointer',
        id: 'mouse',
        actions: [
          { type: 'pointerMove', x: point.x, y: point.y },
          { type: 'pointerDown', button: 0 },
          { type: 'pointerUp', button: 0 },
        ],
      },
    ],
  });
}

const site = await serveSite(port);
const HOST = `${site.origin}/*`;

try {
  report({
    measure: 'browser',
    ok: true,
    facts: { binary: path.relative(os.homedir(), binary), platform: `${os.platform()} ${os.arch()}` },
  });
  for (const variant of [
    { name: 'default', systemAccess: 'none', noPrompt: false },
    { name: '-remote-allow-system-access', systemAccess: 'flag', noPrompt: false },
    { name: 'MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1', systemAccess: 'variable', noPrompt: false },
    {
      name: 'MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1, webextOptionalPermissionPrompts=false',
      systemAccess: 'variable',
      noPrompt: true,
    },
  ] satisfies Variant[]) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ext-e2e-firefox-'));
    let child: ChildProcess | undefined;
    const facts: Record<string, unknown> = {};
    try {
      const started = await start(variant, root);
      child = started.child;
      const { bidi } = started;
      facts.version = started.version;
      const directory = writeProbe(path.join(root, 'probe'), { browser: 'firefox', hosts: [], optionalHosts: [HOST] });
      const t0 = performance.now();
      facts['webExtension.install (folder)'] = await bidi
        .send<{ extension: string }>('webExtension.install', { extensionData: { type: 'path', path: directory } })
        .then(
          (answer) => ({ answer, ms: Math.round(performance.now() - t0) }),
          (error: Error) => ({ error: error.message }),
        );
      // Firefox 157 and 159 give no answer to it in headless mode; with `background: true`, 159 does.
      facts['browsingContext.create'] = await bidi.send('browsingContext.create', { type: 'tab' }).then(
        () => 'created',
        (error: Error) => error.message,
      );
      facts['browsingContext.create, background'] = await bidi
        .send('browsingContext.create', { type: 'tab', background: true })
        .then(
          () => 'created',
          (error: Error) => error.message,
        );
      // The tab Firefox opened at start.
      const tree = await bidi.send<{ contexts: { context: string; url: string }[] }>('browsingContext.getTree', {});
      facts.topLevelContexts = tree.contexts.map((each) => each.url);
      const context = (tree.contexts[0] as { context: string }).context;
      const base = `moz-extension://${UUID}`;
      facts['navigate to the popup'] = await bidi
        .send('browsingContext.navigate', { context, url: `${base}/popup.html`, wait: 'complete' })
        .then(
          () => 'loaded',
          (error: Error) => error.message,
        );
      facts['evaluate in the popup'] = await evaluate<string>(bidi, context, 'typeof probe').catch(
        (error: Error) => `error: ${error.message}`,
      );
      if (facts['evaluate in the popup'] === 'function') {
        // The button asks for the host of `data-origin`: the site of this run.
        await evaluate(bidi, context, `document.body.dataset.origin = ${JSON.stringify(HOST)}`);
        facts.withoutGesture = await evaluate<string>(bidi, context, `ask([${JSON.stringify(HOST)}])`).catch(
          (error: Error) => `error: ${error.message}`,
        );
        facts.withUserActivation = await Promise.race([
          evaluate<string>(bidi, context, `ask([${JSON.stringify(HOST)}])`, true),
          new Promise((resolve) => setTimeout(() => resolve('pending after 3 s'), 3_000)),
        ]).catch((error: Error) => `error: ${error.message}`);
        facts.realClick = await click(bidi, context, '#ask').then(
          () => 'done',
          (error: Error) => `error: ${error.message}`,
        );
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        facts.afterARealClick = await evaluate<string>(bidi, context, 'document.getElementById("state").textContent');
        facts.containsAfter = await evaluate<boolean>(
          bidi,
          context,
          `browser.permissions.contains({ origins: [${JSON.stringify(HOST)}] })`,
        );
        const file = `firefox-popup-${variant.name.replace(/[^a-z]+/gi, '-').replace(/^-|-$/g, '')}.png`;
        facts.capture = await bidi.send<{ data: string }>('browsingContext.captureScreenshot', { context }).then(
          (shot) => {
            fs.writeFileSync(path.join(out, file), Buffer.from(shot.data, 'base64'));
            return file;
          },
          (error: Error) => `error: ${error.message}`,
        );
      }
      await bidi.send('session.end').catch(() => undefined);
      bidi.close();
      const measure: Measure = {
        measure: `firefox BiDi, ${variant.name}`,
        ok: facts['evaluate in the popup'] === 'function',
        facts,
      };
      report(measure);
    } catch (error) {
      report({ measure: `firefox BiDi, ${variant.name}`, ok: false, facts: { ...facts, error: String(error) } });
    } finally {
      if (child !== undefined && child.exitCode === null) {
        child.kill();
        await new Promise((resolve) => child?.once('exit', resolve));
      }
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
} finally {
  await site.stop();
}
