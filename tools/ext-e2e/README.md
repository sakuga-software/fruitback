# ext-e2e

The e2e tool of the extensions (FRU-740). The decisions and the measures are in
[docs/decisions/dev-loop.md](../../docs/decisions/dev-loop.md#the-e2e-tool-of-the-extensions-fru-740).

It loads an unpacked MV3 extension into a Chromium of its own, or into a Firefox driven through
WebDriver BiDi, and hands its surfaces to a Playwright spec, through the browser and never through the code of the extension. Its API names nothing of
Fruitback: the build, the site, the person and the servers come from the spec.

## The fixture `ext`

```ts
import { expect, test } from '../tools/ext-e2e/src/index.ts';

test.use({ extPath: 'dist/chrome-mv3', extHosts: ['http://localhost:4000/*'] });

test('the popup reads its tab', async ({ ext }) => {
  const site = await ext.context.newPage();
  await site.goto('http://localhost:4000/');
  const { page, kind } = await ext.popup({ on: site });
  expect(kind).toBe('action');
});
```

Each test gets a new profile (in the temporary folder of the system, removed after the test) and a
new copy of the extension (in the output folder of the test).

| Option               | What                                                                                       |
| -------------------- | ------------------------------------------------------------------------------------------ |
| `extPath`            | the unpacked extension, as its build writes it; required                                   |
| `extHosts`           | match patterns added to `host_permissions` of the copy: granted at load, with no prompt    |
| `extPermissions`     | more permissions of the copy; a host (`<all_urls>`, a pattern with a scheme) goes to hosts |
| `extAlongside`       | more unpacked extensions, loaded as they are                                               |
| `extWelcomePage`     | the page the extension opens at its install (`welcome.html`): waited for, then closed      |
| `extKeepWelcomePage` | that page stays open                                                                       |
| `extRefuseHosts`     | the refusal: every host of the copy withheld at launch, as « Site access: On click » does  |
| `extArgs`            | more flags for Chromium                                                                    |

`baseURL`, `locale`, `viewport` and `headless` come from the `use` of the Playwright configuration.

| `ext.…`                                                       | What                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `context`, `worker`, `id`, `directory`, `manifest`, `profile` | the persistent context, the service worker, the id, the folder of the copy, its manifest and the folder of the profile                                                                                                                                                                                                                                                      |
| `popup({ on, via? })`                                         | `{ page, kind }`. `kind: 'action'`: the real popup, opened by `Extensions.triggerAction` on the tab of `on`, with `activeTab`. A Chromium without that call, or `via: 'tab'`, gives `kind: 'tab'`: the popup page in a tab behind `on`, with no `activeTab`. `via: 'opened'` takes the real popup that the extension opened itself (`action.openPopup`), and clicks nothing |
| `sidePanel({ on, open? })`                                    | the real side panel of the window of `on`, as a `Page`. With no `open`, the panel the spec opened through the extension, waited for: the tool opens nothing. `open: true` opens it by the click on the icon (`setPanelBehavior`, `triggerAction`, then the behavior of before put back)                                                                                     |
| `options()`                                                   | the options page of the manifest, as a `Page`                                                                                                                                                                                                                                                                                                                               |
| `storage.local`, `storage.session`                            | `get(keys?)`, `set(values)`, `clear()`, through `Extensions.*StorageItems` on a target of the extension                                                                                                                                                                                                                                                                     |
| `grant(hosts)`, `revoke(hosts)`                               | gives or withholds hosts as « Site access » of `chrome://extensions` does, and waits until `permissions.contains` says so. Each host must be written as in the copy's `host_permissions`: any other throws, with its name                                                                                                                                                   |
| `stopWorker()`, `wakeWorker()`, `restartWorker()`             | stops the service worker (its target goes, its memory with it), and starts it again as an event does; `worker` then answers from the new run. While stopped, `worker.evaluate` never answers                                                                                                                                                                                |
| `fireAlarm(name)`                                             | fires the alarm now: it is created again at now with its period, and the call waits until the browser fired it. Its next time moves to one period after now                                                                                                                                                                                                                 |
| `badge({ on })`                                               | the text of the badge on the tab of `on`; the copy must hold the host of that tab                                                                                                                                                                                                                                                                                           |

Without the runner, `launch(options)` answers the same `Ext`, and `ext.close()` closes it. Its
options: `from` and `to` (the build and the folder of its copy), `hosts`, `permissions`,
`alongside`, `welcomePage`, `keepWelcomePage`, `refuseHosts`, `args`, `headless`, `context` (the options of the
persistent context), and `profileParent`, the folder that holds the profile (the temporary folder of
the system by default). A launch that fails removes its profile.
`copyExtension`, `extensionIdOf` and `popupInTab` are exported for a harness of its own, such as
`e2e/bench.ts`.

### What to know

- **The real popup and the side panel are `Page`s of a second connection** (`connectOverCDP` on the
  port of the same browser). They are not in `ext.context.pages()`, and the routes of `ext.context`
  do not apply to their own requests. The connection closes with its page.
- **A surface is the page target at its address that `ext.context` does not list**: a tab that shows
  `sidepanel.html` is not taken for the panel. Two windows with a panel each are refused.
- **`AxeBuilder` on the panel needs `setLegacyMode()`**: its other mode opens a blank tab, and the
  panel follows the active tab.
- **The grant of the click stays with its tab** until the tab navigates: after a real popup, a popup
  in a tab on the same tab still reads its address (measured).
- **The badge is read by the address of the tab.** The tool does not fall back on the active tab:
  bringing a tab to the front fires `tabs.onActivated`, and the extension may change its badge then.
- **`grant`, `revoke` and the refusal open a tab of `chrome://extensions` behind the active tab**,
  call `chrome.developerPrivate` there, and close it: no tab comes to the front. They never answer
  the browser's prompt: give the access first, then click what asks for it.
- **The life of the worker goes through `ServiceWorker.stopWorker` and `startWorker`**, from a
  `manifest.json` page of the extension opened in the background and closed after the call. Its
  load alone wakes a stopped worker. Never `runtime.reload`: the copy does not come back.
- **Read `ext.worker` at each use.** It follows the wakes; a `const { worker } = ext` keeps the
  object of that moment. Playwright gave the same `Worker` after a wake on Chromium 156, but the
  tool takes a new one if it ever comes.
- **Every launch opens a DevTools port on `127.0.0.1`** (`--remote-debugging-port=0`), for the second
  connection.
- **`ext` comes once the service worker is `activated`**: its script ran, so the listeners it adds
  at the top of its script hear the first steps of the spec. A listener added after an `await` may
  still miss them.

## Firefox: the fixture `extFirefox`

The same extension in Firefox, through WebDriver BiDi (FRU-766). Playwright drives its Firefox
through a protocol of its own, with no call for an extension: the driver starts the same binary and
speaks BiDi to it. Give `extPath` the build for Firefox; its manifest needs
`browser_specific_settings.gecko.id`.

```ts
import { expect, test } from '../tools/ext-e2e/src/index.ts';

test.use({ extPath: 'dist/firefox-mv3', extHosts: ['http://localhost:4000/*'] });

test('the popup asks for the site', async ({ extFirefox }) => {
  const { page, kind } = await extFirefox.popup(); // kind: 'tab', always
  await page.click('#ask'); // a real click, through the input of the browser
  await expect.poll(() => page.textContent('#state')).toBe('granted');
  await page.screenshot({ path: test.info().outputPath('popup.png') });
});
```

It reads `extPath`, `extHosts`, `extPermissions`, `headless` and `viewport`; the other options are
for Chromium, and `extFirefox` throws when a spec sets one. Without the runner,
`launchFirefox(options)` answers the same `FirefoxExt`: `from`, `to`, `hosts`, `permissions`,
`headless`, `viewport`, `prefs` (more preferences of the profile), `binary` and `profileParent`.

| `extFirefox.…`                                           | What                                                                                                   |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `version`, `id`, `origin`                                | the version of Firefox, the id of the extension (`gecko.id`) and its address, `moz-extension://<uuid>` |
| `directory`, `manifest`, `profile`                       | the folder of the copy, its manifest and the folder of the profile                                     |
| `popup({ on?, via? })`                                   | `{ page, kind: 'tab' }`: the popup page in a new tab, with no `activeTab`. `via: 'opened'` throws      |
| `options()`                                              | the options page of the manifest, in a new tab                                                         |
| `page(file)`                                             | any page of the extension, in a new tab: the sidebar is `page('sidebar.html')`                         |
| `newPage(url?)`                                          | a new tab behind the active one                                                                        |
| `sidePanel`, `badge`, `grant`, `revoke`, `storage.*`     | throw `… is not in Firefox`, with what to do instead                                                   |
| `stopWorker`, `wakeWorker`, `restartWorker`, `fireAlarm` | throw the same way: Firefox runs an event page, and BiDi has no call for the alarms                    |

A `FirefoxPage` is not a Playwright `Page`: `url()`, `goto(url)`, `click(selector, { timeout? })`,
`textContent(selector)`, `evaluate(run, arg?)`, `screenshot({ path? })` and `close()`.

### What to know

- **Firefox starts with `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1`**: without it, Firefox 159 refuses every
  command of BiDi on a page of an extension. The flag `-remote-allow-system-access` is not enough
  there.
- **Every page opens in a new tab behind the active one** (`browsingContext.create` with
  `background: true`): without `background`, headless Firefox never answers the call.
- **A click is an input of the person** (`input.performActions`): a handler that needs a gesture
  runs. `permissions.request` from `evaluate` is refused, even with a user activation.
- **A host the extension asks for after a click is granted with no prompt**: the profile sets
  `extensions.webextOptionalPermissionPrompts` to `false`. A host in `extHosts` is granted at install.
- **`evaluate` sends its function as text, and its argument and its answer as JSON**: a closure
  does not reach the page, and a value JSON cannot hold does not come back.
- **The address of BiDi is a free port** (`--remote-debugging-port 0`), read from what Firefox
  prints: the workers of a run do not meet.

## The tests

`e2e/ext-e2e.spec.ts` (Chromium) and `e2e/ext-e2e-firefox.spec.ts` (Firefox), one per surface,
against the probe of `spikes/probe.ts`: a small extension that knows nothing of Fruitback, served on
a free port. They run in the parts of the E2E suite, and need none of its servers:

```bash
pnpm exec playwright install chromium firefox
pnpm exec playwright test e2e/ext-e2e.spec.ts e2e/ext-e2e-firefox.spec.ts
```

## The spikes

The measures of step 1: what each browser lets a test drive.

```bash
node tools/ext-e2e/spikes/chromium.ts <output folder> [port]   # the Chromium of @playwright/test
node tools/ext-e2e/spikes/firefox.ts <output folder> [port]    # the Firefox of @playwright/test, over BiDi (about 70 s)
```

Each measure prints one line of JSON, and the captures go to the output folder. The page of the
probe is served on `port` (47431 by default) and Firefox's BiDi on `port + 1`. Nothing here runs in
CI: these are measures, not tests. The probe writes its `manifest.json` at run time, in a temporary
folder, so the repository holds no manifest for it.

To measure the Chromium of CI itself, run the spike in the image of the job `e2e-shard`:

```bash
docker run --rm --init --ipc=host -v "$PWD":/w:ro -v "$PWD/out":/out -w /w \
  mcr.microsoft.com/playwright:v1.65.1-noble node tools/ext-e2e/spikes/chromium.ts /out
```
