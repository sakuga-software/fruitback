import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

/**
 * The probe: a small MV3 extension that the spikes load, and a local page for its tab (FRU-740, step 1).
 *
 * The manifest is written at run time, into a folder of the run. It is not in the repository: a
 * committed `manifest*.json` is a path only the owner may merge, and the probe needs a different
 * manifest for each browser and each measure.
 *
 * The probe knows nothing of Fruitback. Each page answers what the browser gives it on
 * `globalThis.probe()`, so a spike reads the facts with one evaluate.
 */

export type Browser = 'chromium' | 'firefox';

export type ProbeOptions = {
  browser: Browser;
  /** Hosts granted at load (`host_permissions`). */
  hosts?: string[];
  /** Hosts the probe may ask for later (`optional_host_permissions`). */
  optionalHosts?: string[];
  /** The path of the options page. The tests of the tool give another one than `options.html`. */
  optionsPage?: string;
};

const PAGE = (title: string) => `<!doctype html>
<meta charset="utf-8">
<title>${title}</title>
<style>body{font:14px system-ui;margin:12px;min-width:240px}button{font:inherit}</style>
<h1>${title}</h1>
<p id="state">loaded</p>
<button id="ask" type="button">Ask for the site</button>
<script src="page.js"></script>
`;

/**
 * Runs in the popup, the side panel and the options page. `probe()` answers what this page sees:
 * the address of the active tab is readable only with `activeTab` (or `tabs`, or the host).
 */
const PAGE_SCRIPT = `
const api = globalThis.browser ?? globalThis.chrome;
globalThis.asked = null;
globalThis.probe = async () => {
  const [tab] = await api.tabs.query({ active: true, currentWindow: true });
  return { page: location.pathname, activeTabUrl: tab?.url ?? null, asked: globalThis.asked };
};
globalThis.ask = (origins) => {
  globalThis.asked = 'pending';
  return api.permissions.request({ origins }).then(
    (granted) => { globalThis.asked = granted ? 'granted' : 'refused'; return globalThis.asked; },
    (error) => { globalThis.asked = 'error: ' + error.message; return globalThis.asked; },
  );
};
document.getElementById('ask').addEventListener('click', () => {
  ask([document.body.dataset.origin ?? 'http://localhost:47431/*']).then((state) => {
    document.getElementById('state').textContent = state;
  });
});
api.runtime.sendMessage({ opened: location.pathname }).catch(() => undefined);
`;

/**
 * The background: it counts the pages that opened, the changes of its host access and the alarms it
 * fired, and answers its permissions and its storage. `instance` names each run of its script.
 * Its badge reads `all` on every tab, and `mark(url, text)` sets the text of the tab of `url`.
 */
const BACKGROUND = `
const api = globalThis.browser ?? globalThis.chrome;
// A name of this run of the script: a worker that wakes again runs it from the top, with another.
globalThis.instance = Math.random().toString(36).slice(2);
globalThis.opened = [];
globalThis.access = [];
globalThis.activated = 0;
api.runtime.onMessage.addListener((message) => { if (message.opened) globalThis.opened.push(message.opened); });
// The changes of host access, in the order the extension received them.
api.permissions.onAdded.addListener((p) => globalThis.access.push('added ' + (p.origins ?? []).join(',')));
api.permissions.onRemoved.addListener((p) => globalThis.access.push('removed ' + (p.origins ?? []).join(',')));
// A tab brought to the front: an extension may change its badge then.
api.tabs.onActivated.addListener(() => { globalThis.activated += 1; });
// The alarms it fired, kept in the storage: the worker that fired one may be stopped since.
api.alarms.onAlarm.addListener(async (alarm) => {
  const { fired = [] } = await api.storage.session.get('fired');
  await api.storage.session.set({ fired: [...fired, { name: alarm.name, by: globalThis.instance }] });
});
globalThis.probe = async () => ({
  instance: globalThis.instance,
  opened: globalThis.opened,
  access: globalThis.access,
  activated: globalThis.activated,
  permissions: await api.permissions.getAll(),
  storage: await api.storage.local.get(null),
  session: await api.storage.session.get(null),
});
api.runtime.onInstalled.addListener(() => {
  api.storage.local.set({ installedAt: 'install' });
  // One alarm each hour, and one alarm in a day, once: neither fires during a test by itself.
  api.alarms.create('hourly', { periodInMinutes: 60 });
  api.alarms.create('tomorrow', { delayInMinutes: 24 * 60 });
});
api.storage.session.set({ startedAt: 'start' });
api.action.setBadgeText({ text: 'all' });
// The text of the tab that shows \`url\`, set when a test asks, once the tab has loaded. Set from
// \`tabs.onUpdated\`, it was lost now and then: a navigation clears the text of its tab, and on CI
// that came after the last update twice (runs 48048889889 and 48055138392).
globalThis.mark = async (url, text) => {
  const tabs = (await api.tabs.query({})).filter((tab) => tab.url === url);
  if (tabs.length !== 1) throw new Error(tabs.length + ' tabs show ' + url);
  await api.action.setBadgeText({ tabId: tabs[0].id, text });
};
`;

/** Writes the probe for `options.browser` into `directory`, and answers the directory. */
export function writeProbe(directory: string, options: ProbeOptions): string {
  fs.mkdirSync(directory, { recursive: true });
  const firefox = options.browser === 'firefox';
  const manifest: Record<string, unknown> = {
    manifest_version: 3,
    name: 'ext-e2e probe',
    version: '1.0.0',
    action: { default_popup: 'popup.html', default_title: 'ext-e2e probe' },
    options_ui: { page: options.optionsPage ?? 'options.html', open_in_tab: true },
    permissions: ['activeTab', 'storage', 'alarms', ...(firefox ? [] : ['sidePanel'])],
    host_permissions: options.hosts ?? [],
    optional_host_permissions: options.optionalHosts ?? [],
    // Firefox runs an event page; it has no service worker in MV3.
    background: firefox ? { scripts: ['background.js'] } : { service_worker: 'background.js' },
  };
  if (firefox) {
    manifest.browser_specific_settings = { gecko: { id: 'probe@ext-e2e.test' } };
    manifest.sidebar_action = { default_panel: 'panel.html' };
  } else {
    manifest.side_panel = { default_path: 'panel.html' };
  }
  fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify(manifest, null, 2));
  for (const [file, title] of [
    ['popup.html', 'Probe popup'],
    ['panel.html', 'Probe panel'],
    [options.optionsPage ?? 'options.html', 'Probe options'],
  ] as const) {
    fs.writeFileSync(path.join(directory, file), PAGE(title));
  }
  fs.writeFileSync(path.join(directory, 'page.js'), PAGE_SCRIPT);
  fs.writeFileSync(path.join(directory, 'background.js'), BACKGROUND);

  return directory;
}

/**
 * Serves one page on `port` (0 for a free one), for the tab the probe acts on. Answers its origin
 * and a function that stops it.
 */
export async function serveSite(port: number): Promise<{ origin: string; stop: () => Promise<void> }> {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><title>Probe site</title><h1>Probe site</h1>');
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });

  const address = server.address();

  return {
    origin: `http://localhost:${typeof address === 'object' && address !== null ? address.port : port}`,
    stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** One measure: its name, whether it worked, and the facts that show it. */
export type Measure = { measure: string; ok: boolean; facts: Record<string, unknown> };

export function report(measure: Measure): Measure {
  process.stdout.write(`${JSON.stringify(measure)}\n`);

  return measure;
}
