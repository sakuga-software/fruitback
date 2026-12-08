# ext-e2e

The e2e tool of the extensions: a Playwright fixture that loads an unpacked extension into a browser
of its own and hands its surfaces to a spec, through the browser and never through the code of the
extension. The decisions and the measures behind it are in
[docs/decisions/dev-loop.md](../../docs/decisions/dev-loop.md#the-e2e-tool-of-the-extensions-fru-740).

Its API names no extension, no site, no person and no server: the build, the hosts and the pages
come from the spec.

This page is the guide of the API. Each surface has an example, what it does when the browser does
not allow it, and what was measured, on which version.

## What was measured, and where

Every sentence below about a browser names its version. The versions are these:

| Browser               | Playwright | Where                                                                 | What ran there                                                                     |
| --------------------- | ---------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Chromium 156.0.8078.4 | 1.64.1     | macOS arm64                                                           | the spike of step 1, and every timing and behaviour measured in the steps after it |
| Chrome 156.0.8078.80  | 1.64.1     | the image `mcr.microsoft.com/playwright:v1.64.1-noble`, x86_64, arm64 | the spike of step 1: the same results, except the timings said                     |
| Chromium 159          | 1.65.1     | macOS arm64, and the image `v1.65.1-noble` of CI                      | the tests of the tool (`e2e/ext-e2e.spec.ts`) pass; no timing measured again       |
| Firefox 157.0         | 1.64.1     | macOS arm64                                                           | the spike of step 1                                                                |
| Firefox 159.0         | 1.65.1     | macOS arm64 (the spike and the tests), the image `v1.65.1-noble`      | the driver and its tests (`e2e/ext-e2e-firefox.spec.ts`)                           |
| Safari                |            |                                                                       | nothing: no driver loads an extension in it ([Safari](#safari))                    |

« Passes on Chromium 159 » means the test of that surface passed there. The numbers (milliseconds,
counts) are those of Chromium 156 unless a line says otherwise.

## Set up

```ts
import { expect, test } from '<path>/tools/ext-e2e/src/index.ts';

test.use({ extPath: 'dist/chrome-mv3', extHosts: ['http://localhost:4000/*'] });

test('the popup reads its tab', async ({ ext }) => {
  const site = await ext.context.newPage();
  await site.goto('http://localhost:4000/');
  const { page, kind } = await ext.popup({ on: site });
  expect(kind).toBe('action');
  await expect(page.getByRole('heading')).toBeVisible();
});
```

Each test gets a new profile (in the temporary folder of the system, removed after the test) and a
new copy of the extension (in the output folder of the test, kept for the report). The copy is the
build with the hosts and the permissions of the spec added to its manifest: a browser asks a person
before it grants a host at run time, and automation cannot answer that prompt (Chromium 151 and 156,
Firefox 157 and 159, measured). A host in the manifest is granted at load.

| Option               | What                                                                                       |
| -------------------- | ------------------------------------------------------------------------------------------ |
| `extPath`            | the unpacked extension, as its build writes it; required                                   |
| `extHosts`           | match patterns added to `host_permissions` of the copy: granted at load, with no prompt    |
| `extPermissions`     | more permissions of the copy; a host (`<all_urls>`, a pattern with a scheme) goes to hosts |
| `extAlongside`       | more unpacked extensions, loaded as they are (Chromium only)                               |
| `extWelcomePage`     | the page the extension opens at its install (`welcome.html`): waited for, then closed      |
| `extKeepWelcomePage` | that page stays open                                                                       |
| `extRefuseHosts`     | the refusal: every host of the copy withheld at launch ([the refusal](#the-refusal))       |
| `extArgs`            | more flags for Chromium                                                                    |

`baseURL`, `locale`, `viewport` and `headless` come from the `use` of the Playwright configuration.

The fixture `ext` is Chromium; `extFirefox` is the same extension in Firefox
([Firefox](#firefox-extfirefox-and-launchfirefox)). A spec takes the one it needs.

`ext` comes once the service worker of the copy is `activated`: its script ran, so the listeners it
adds at the top of its script hear the first steps of the spec. On Chromium 156, Playwright listed
the worker up to 119 ms before its script started, and the browser dropped the `tabs.onUpdated` of
the first page in 3 runs of 160. With the wait: 0 failures in 240 runs of that test, then in 650
runs of the whole file. A listener added after an `await` may still miss the first steps. An
extension with no `background.service_worker` is refused at launch.

The examples call `chrome.*` inside the pages and the worker of the extension. Declare it in the
spec (`declare const chrome: …`), or cast `globalThis`, as `e2e/ext-e2e.spec.ts` does.

## The surfaces in Chromium: `ext`

| `ext.…`                                                       | What                                                                                       |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `context`, `worker`, `id`, `directory`, `manifest`, `profile` | the persistent context, the service worker, the id, the copy, its manifest and the profile |
| `popup({ on, via? })`                                         | [the popup](#extpopup), as `{ page, kind }`                                                |
| `sidePanel({ on, open? })`                                    | [the side panel](#extsidepanel), as a `Page`                                               |
| `options()`                                                   | [the options page](#extoptions), as a `Page`                                               |
| `storage.local`, `storage.session`                            | [the storage](#extstorage): `get(keys?)`, `set(values)`, `clear()`                         |
| `badge({ on })`                                               | [the text of the badge](#extbadge) on the tab of `on`                                      |
| `grant(hosts)`, `revoke(hosts)`                               | [host access](#extgrant-and-extrevoke), given and withheld during the spec                 |
| `stopWorker()`, `wakeWorker()`, `restartWorker()`             | [the life of the worker](#extstopworker-extwakeworker-extrestartworker)                    |
| `fireAlarm(name)`                                             | [an alarm, now](#extfirealarm)                                                             |
| `close()`                                                     | closes the browser and removes the profile; the fixture calls it                           |

### `ext.popup`

```ts
const { page, kind } = await ext.popup({ on: site });
expect(kind).toBe('action'); // the real popup, with activeTab on the tab of `site`
await page.getByRole('button', { name: 'Save' }).click();
```

`popup({ on, via })` answers `{ page, kind }`, and `kind` says which popup the spec got:

- `via: 'action'`, the default: the click on the icon, by `Extensions.triggerAction` of CDP on the
  tab of `on`. The real popup, with `activeTab` on that tab: `kind: 'action'`.
- `via: 'tab'`: the popup page in a new tab behind `on`, with no `activeTab`: `kind: 'tab'`. `on`
  stays the active tab, since the popup acts on the active tab of its window.
- `via: 'opened'`: the real popup that the extension opened itself (`action.openPopup`). The tool
  clicks nothing and waits for it: `kind: 'opened'`.

The real popup is a `Page` of a second connection to the same browser (`connectOverCDP`). It is not
in `ext.context.pages()`, the routes of `ext.context` do not apply to its own requests, and the
connection closes with the page.

When the browser does not allow it: a Chromium whose CDP has no `Extensions.triggerAction` gives the
popup in a tab, `kind: 'tab'`, with no error; any other refusal of the call throws. Chromium 156 and
159 both have the call, so the fallback ran in no measure. `via: 'opened'` with no popup open throws
after 10 s. A manifest with no `action.default_popup` throws. In Firefox the popup is always a tab
([Firefox](#firefox-extfirefox-and-launchfirefox)).

Measured:

- Chromium 156, headless, with no flag: the real popup opens, and `tabs.query` in it reads the
  address of the site, which only the click grants. 200 openings, 0 failures; medians of 57 to
  70 ms, the first opening of a browser 267 to 326 ms.
- Chromium 156: the grant of the click stays with its tab until the tab navigates. After a real
  popup, a popup in a tab on the same tab still reads the address: a control of « no `activeTab` »
  opens on another tab.
- Chromium 159: the test of the popup passes (`kind: 'action'`, the address read; the tab with no
  address).
- `on` must have an address of its own: two tabs at the same address throw, and the error says so.

### `ext.sidePanel`

```ts
// The panel that the extension opens: the spec clicks what opens it, the tool waits for it.
const { page: popup } = await ext.popup({ on: site });
await popup.getByRole('button', { name: 'Open the panel' }).click();
const panel = await ext.sidePanel({ on: site });

// Or the tool opens it, by the click on the icon.
const opened = await ext.sidePanel({ on: site, open: true });
await expect(opened.getByRole('heading')).toBeVisible();
```

`sidePanel({ on, open })` answers the real side panel of the window of `on`, as a `Page` of the
second connection, like the real popup. With no `open`, the tool opens nothing and waits 10 s for
the panel: a button that opens no panel fails the spec. With `open: true`, the tool sets
`sidePanel.setPanelBehavior({ openPanelOnActionClick: true })`, sends `Extensions.triggerAction` on
the tab of `on`, then puts back the behaviour it read before. A panel that is open already is taken
as it is.

When the browser does not allow it: there is no fallback, since a tab that shows the panel's page is
not the panel. `open: true` on a Chromium with no `Extensions.triggerAction` throws the error of
CDP; with no `open`, a panel that never opens throws after 10 s. A manifest with no
`side_panel.default_path` throws, and so do two panels at the same address (two windows). Firefox
throws ([Firefox](#what-throws-in-firefox)).

Measured:

- Chromium 156: the panel is a target of type `page`, like a tab at the same address, and
  Playwright's context lists neither the panel nor the popup. The tool takes the target that the
  context does not list, so a tab that shows the panel's page is never taken for the panel.
- Chromium 156: on that `Page`, a locator, `evaluate`, a click and a screenshot each work.
- Chromium 156: the panel reads no `activeTab`. The click that opens it grants it to the popup only.
- Chromium 156: `AxeBuilder` on the panel needs `setLegacyMode()`. Its other mode opens a blank tab
  for its last step, and the panel follows the active tab.
- Chromium 159: the test of the panel passes (`runtime.getContexts` counts it as `SIDE_PANEL`, the
  behaviour of the icon put back, the popup of `action.openPopup` taken as `opened`).

### `ext.options`

```ts
const options = await ext.options();
await options.getByLabel('Mode').selectOption('team');
```

The options page of the manifest (`options_ui.page`, or `options_page`), in a new tab of
`ext.context`. It is an ordinary `Page`: the routes of the context apply.

When the browser does not allow it: Chromium 156 and 159 and Firefox 159 open it, since it is a page
of the extension at its address. A manifest that declares no options page throws. In Firefox,
`extFirefox.options()` opens it in a tab as a `FirefoxPage`.

Measured: Chromium 156 and 159, the test opens the page that the manifest declares
(`settings.html` in the probe, not a guessed `options.html`). Firefox 159, the same test passes.

### `ext.storage`

```ts
await ext.storage.local.set({ theme: 'dark', seen: { welcome: true } });
expect(await ext.storage.local.get(['theme'])).toEqual({ theme: 'dark' });
await ext.storage.session.clear();
```

`storage.local` and `storage.session` read and write the storage of the extension through
`Extensions.getStorageItems`, `setStorageItems` and `clearStorageItems` of CDP, never through the
code of the extension. `get()` answers every item, `get(keys)` only those; `set(values)` merges.

When the browser does not allow it: a refusal of CDP throws, with its method and the browser's
message. The call goes to the service worker, or to a page of the extension when the worker is
stopped; with neither, it throws `no target of the extension`. Firefox throws: read the storage
from a page of the extension with `page.evaluate()`.

Measured:

- Chromium 156: the calls work only on a target of the extension. On the session of the browser
  they answer `No associated browser context.`; on a tab of a site, `Extension not found.`
- Chromium 156: the values come back as they are stored, objects included, and `set` takes objects.
  The types of Playwright say strings, and are wrong there.
- Chromium 156: `storage.session` is kept when the worker stops; what the worker held in memory is
  gone.
- Chromium 159: the test of the storage passes (the session area does not hold the local items).

### `ext.badge`

```ts
test.use({ extHosts: ['http://localhost:4000/*'] });

test('the badge counts the notes of the page', async ({ ext }) => {
  const site = await ext.context.newPage();
  await site.goto('http://localhost:4000/pricing');
  await expect.poll(() => ext.badge({ on: site })).toBe('2');
});
```

The text of the badge on the tab of `on`: the text of that tab, or the text of every tab when the
extension set none for it. The worker finds the tab by its address. The tool does not fall back on
the active tab: bringing a tab to the front fires `tabs.onActivated`, and the extension may change
its badge then.

When the browser does not allow it: a tab whose address the worker cannot read throws, and says that
the copy must hold the host of the site; two tabs at the same address throw too. Firefox throws.

Measured: Chromium 156, the worker reads the address of a tab only for a host the copy holds.
Chromium 159, the test of the badge passes (`7` on the tab, `all` on a tab with no text of its own).

### `ext.grant` and `ext.revoke`

```ts
test.use({ extHosts: ['http://localhost:4000/*'] });

test('the popup asks again once the site is withheld', async ({ ext }) => {
  await ext.revoke(['http://localhost:4000/*']);
  // … the path of a site the extension may not read …
  await ext.grant(['http://localhost:4000/*']);
  // … a click on what calls permissions.request answers at once, with no prompt
});
```

`grant(hosts)` and `revoke(hosts)` give and withhold hosts as « Site access » of
`chrome://extensions` does, then wait up to 10 s until `permissions.contains` in the worker says so.
They call `chrome.developerPrivate` in a tab of `chrome://extensions`, opened behind the active tab
and closed after the call: no tab comes to the front. They never answer the browser's prompt: give
the access first, then click what asks for it.

When the browser does not allow it: each host must be a pattern of the copy's `host_permissions`,
written as there. Any other throws before a call, with its name and the hosts the copy declares:
add it to `extHosts`. A change that the browser does not make within 10 s throws, with the hosts
still held or still missing. Firefox throws: put the host in the copy with `extHosts`, or click what
calls `permissions.request`.

Measured on Chromium 156:

- `addHostPermission` of a host the copy does not declare answers with no error and grants nothing;
  `removeHostPermission` of one fires `permissions.onRemoved` all the same; a narrower pattern than
  the declared one throws `Invalid host`. Hence the check of the tool.
- A host of `optional_host_permissions` is not changed by these calls: `contains` stays false.
- Each call takes 2 to 28 ms (28 under x86_64 emulation, in the image of CI). The extension
  receives `permissions.onRemoved` and `onAdded`, as for a person.
- After a grant, a click on a button that calls `permissions.request` answers `granted` at once,
  with no prompt.

Chromium 159: the three tests of the access pass.

### The refusal

```ts
test.use({ extHosts: ['http://localhost:4000/*', 'http://localhost:4001/*'], extRefuseHosts: true });

test('a site refused at launch, then one given back', async ({ ext }) => {
  // every host of the copy is withheld here
  await ext.grant(['http://localhost:4000/*']);
});
```

`extRefuseHosts: true` (`refuseHosts` in `launch()`) withholds every host of the copy at launch, as
a person who sets « Site access » to « On click »
(`updateExtensionConfiguration({ hostAccess: 'ON_CLICK' })`). The hosts stay declared, so `grant()`
gives one back.

When the browser does not allow it: a copy that declares no host throws, and says to give them with
`extHosts`. `extFirefox` refuses the option: `extFirefox does not read extRefuseHosts: Chromium
only`.

Measured: Chromium 156, after `ON_CLICK` every host answers `contains` false, and
`addHostPermission` then gives one back. Chromium 159, the test of the refusal passes.

### `ext.worker`

```ts
const id = await ext.worker.evaluate(() => chrome.runtime.id);
```

The service worker of the copy, a Playwright `Worker`. Read `ext.worker` at each use: it follows the
wakes, and a `const { worker } = ext` keeps the object of that moment.

When the browser does not allow it: while the worker is stopped, `ext.worker.evaluate` never
answers; wake it first. Firefox runs an event page and has no service worker: `extFirefox` has no
`worker`, and its life calls throw.

Measured: Chromium 156, Playwright keeps its `Worker` after a wake, and the same object answers from
the new run. The tool takes a new one if Playwright ever gives one. Chromium 159: the tests that
read it pass.

### `ext.stopWorker`, `ext.wakeWorker`, `ext.restartWorker`

```ts
await ext.stopWorker(); // as the browser does when the worker is idle
await ext.wakeWorker(); // as an event does: the script runs again, from the top
expect(await ext.storage.session.get()).toEqual({ draft: 'kept' });
await ext.restartWorker(); // both
```

`stopWorker()` stops the service worker by `ServiceWorker.stopWorker`, then waits until its target is
gone: what it held in memory goes with it. `wakeWorker()` starts it by `ServiceWorker.startWorker`,
then waits until `ext.worker` answers. Both run from `manifest.json` of the extension, opened in the
background with `Target.createTarget` and closed after the call. Never `runtime.reload`: an
extension loaded with `--load-extension` does not come back.

When the browser does not allow it: a worker that does not stop, or does not answer, within 5 s
throws. Firefox throws: it runs an event page, not a service worker.

Measured on Chromium 156:

- The stop takes 12 to 14 ms, the start 2 or 3 ms.
- `Target.closeTarget` stops a worker too, but not once `startWorker` started it. The tool uses the
  pair of the `ServiceWorker` domain.
- The load of a page of the extension starts a stopped worker by itself, within 500 ms; a message
  from a page of the extension wakes it in 0 to 5 ms. With nothing sent, it stays stopped for 2 s,
  and a running worker was not stopped in 40 s idle.

Chromium 159: the test of the stop and the wake passes (another run of the script, its memory gone,
the session storage kept).

### `ext.fireAlarm`

```ts
await ext.fireAlarm('sync'); // alarms.onAlarm runs now
await expect.poll(async () => (await ext.storage.local.get(['syncedAt'])).syncedAt).toBeDefined();
```

`fireAlarm(name)` creates the alarm again at now, with its own period, from a page of the extension,
then waits until the browser fired it: a one-time alarm is gone, a periodic one has its next time.
Its next time moves to one period after now. What the extension does then, the spec polls.

When the browser does not allow it: an alarm that the extension did not set throws, with its name.
An alarm that does not fire within 5 s throws. Firefox throws: BiDi has no call for the alarms.

Measured on Chromium 156:

- An alarm created again with `when: Date.now()` runs `onAlarm` 983 to 999 ms after on a running
  worker, and 3 to 8 ms after on a stopped one, which it wakes. The first alarm of a new browser
  fires at once. So a `fireAlarm()` on a running worker takes about one second.
- The tool's page wakes a stopped worker before the alarm does: after `stopWorker()`, the alarm
  fires in a running worker.
- After the fire, the period stays and the next time is one period after the fire.

Chromium 159: the test of the alarms passes.

## Firefox: `extFirefox` and `launchFirefox`

```ts
import { expect, test } from '<path>/tools/ext-e2e/src/index.ts';

test.use({ extPath: 'dist/firefox-mv3', extHosts: ['http://localhost:4000/*'] });

test('the popup asks for the site', async ({ extFirefox }) => {
  const { page, kind } = await extFirefox.popup(); // kind: 'tab', always
  await page.click('#ask'); // a real click, through the input of the browser
  await expect.poll(() => page.textContent('#state')).toBe('granted');
  await page.screenshot({ path: test.info().outputPath('popup.png') });
});
```

Playwright drives its Firefox through a protocol of its own, with no call for an extension. The
driver starts the same binary and speaks WebDriver BiDi to it, with Node's `WebSocket`. Give
`extPath` the build for Firefox: its manifest needs `browser_specific_settings.gecko.id`.

`extFirefox` reads `extPath`, `extHosts`, `extPermissions`, `headless` and `viewport`. It throws when
a spec sets `extAlongside`, `extWelcomePage`, `extRefuseHosts` or `extArgs`: those are for Chromium.

| `extFirefox.…`                     | What                                                                                                   |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `version`, `id`, `origin`          | the version of Firefox, the id of the extension (`gecko.id`), and its address `moz-extension://<uuid>` |
| `directory`, `manifest`, `profile` | the folder of the copy, its manifest and the folder of the profile                                     |
| `popup({ on?, via? })`             | `{ page, kind: 'tab' }`: the popup page in a new tab, with no `activeTab`. `on` is not read            |
| `options()`                        | the options page of the manifest, in a new tab                                                         |
| `page(file)`                       | any page of the extension, in a new tab: the sidebar is `page('sidebar.html')`                         |
| `newPage(url?)`                    | a new tab behind the active one                                                                        |
| `close()`                          | closes Firefox and removes the profile; the fixture calls it                                           |

A `FirefoxPage` is not a Playwright `Page`. It has `url()`, `goto(url)`, `click(selector, options?)`
(it waits `options.timeout` ms for the element, 5 s by default), `textContent(selector)`,
`evaluate(run, arg?)`, `screenshot({ path? })` and `close()`. `evaluate` sends its function as text,
and its argument and its answer as JSON: a closure does not reach the page, and a value JSON cannot
hold does not come back.

Measured on Firefox 159 (Playwright 1.65.1), against Firefox 157 (Playwright 1.64.1):

| What                                                                   | Firefox 157                                             | Firefox 159                                              |
| ---------------------------------------------------------------------- | ------------------------------------------------------- | -------------------------------------------------------- |
| `webExtension.install` of a folder                                     | 106 to 152 ms                                           | 106 to 115 ms                                            |
| `browsingContext.create`, headless                                     | no answer in 15 s                                       | no answer in 15 s; with `background: true`, a tab behind |
| A page of the extension, flag `-remote-allow-system-access`            | loaded                                                  | refused: `not allowed in this context`                   |
| The same, variable `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1`                  | not measured                                            | loaded; a script runs in it                              |
| A real click (`input.performActions`) there                            | refused: `privileged scope`                             | works: its handler can call `permissions.request`        |
| A capture (`browsingContext.captureScreenshot`) there                  | refused, the same                                       | works                                                    |
| `permissions.request` from a script, with a user activation            | refused: `may only be called from a user input handler` | the same                                                 |
| A host asked after a real click, `webextOptionalPermissionPrompts` off | not measured                                            | granted, with no prompt                                  |
| A host in `host_permissions` of the copy                               | not measured                                            | granted at install                                       |

What the driver does with it, on Firefox 159:

- It starts Firefox with `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1` and `--remote-debugging-port 0`, and
  reads the address of BiDi that Firefox prints: a free port, so the workers of a run do not meet.
- Every page opens in a new tab behind the active one (`browsingContext.create` with `background:
  true`).
- The profile fixes the uuid of the extension (`extensions.webextensions.uuids`), so `origin` is
  known before the install, and sets `extensions.webextOptionalPermissionPrompts` to `false`: a host
  that the extension asks for after a real click is granted. Nothing answers a prompt.
- A click is an input of the person: a handler that needs a gesture runs.
- The six tests of the driver took 11.8 s on CI, in the image `v1.65.1-noble`.

Without the runner, `launchFirefox(options)` answers the same `FirefoxExt`. Its options: `from`, `to`,
`hosts`, `permissions`, `headless`, `viewport`, `prefs` (more preferences of the profile), `binary`
(the Firefox of `@playwright/test` by default) and `profileParent`.

### What throws in Firefox

Each call below rejects with `… is not in Firefox:` and what to do instead; the test of the driver
checks each message on Firefox 159. WebDriver BiDi has no command for these surfaces: that is read in
its specification, not measured, and a new Firefox may change it.

| Call                                                     | Why, and what to do instead                                                            |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `popup({ via: 'opened' })`                               | BiDi does not reach the real popup                                                     |
| `sidePanel()`                                            | BiDi does not reach the sidebar: open its page in a tab with `page('<default_panel>')` |
| `badge()`                                                | BiDi does not reach the toolbar                                                        |
| `grant()`                                                | put the host in the copy (`extHosts`), or click what calls `permissions.request`       |
| `revoke()`                                               | BiDi has no call for the permissions of an extension                                   |
| `storage.local.*`, `storage.session.*`                   | read the storage from a page of the extension with `page.evaluate()`                   |
| `stopWorker`, `wakeWorker`, `restartWorker`, `fireAlarm` | Firefox runs an event page, not a service worker; BiDi has no call for the alarms      |

## Safari

Nothing here drives Safari, and no driver was measured on it. The documentation of Apple, read on
2026-11-28 and not measured here, names no way for safaridriver to load an extension, and says that
« Allow unsigned extensions » resets at each close of Safari. A smoke test of the Xcode build and a
checklist that a person plays stand in for it: see
[docs/decisions/extension.md](../../docs/decisions/extension.md#the-smoke-test-of-the-xcode-build-fru-767).

## Without the runner

`launch(options)` answers the same `Ext` as the fixture, and `ext.close()` closes it. Its options:
`from` and `to` (the build and the folder of its copy), `hosts`, `permissions`, `alongside`,
`welcomePage`, `keepWelcomePage`, `refuseHosts`, `args`, `headless`, `context` (the options of the
persistent context), and `profileParent`, the folder that holds the profile (the temporary folder
of the system by default: a profile can hold the tokens of a session, and a runner may upload its
output folder). A launch that fails removes its profile.

For a harness of its own: `copyExtension({ from, to, hosts?, permissions? })` writes the copy,
`extensionIdOf(directory)` computes the id Chromium gives it, and `popupInTab(loaded, site, path)`
opens the popup page in a tab behind `site`.

Every launch in Chromium opens a DevTools port on `127.0.0.1` (`--remote-debugging-port=0`), for the
second connection. The full Chromium runs, in its new headless mode (`channel: 'chromium'`): the
headless shell of Playwright loads no extension (Chromium 151, measured).

## The tests

`e2e/ext-e2e.spec.ts` (Chromium) and `e2e/ext-e2e-firefox.spec.ts` (Firefox), one per surface,
against the probe of `spikes/probe.ts`: a small extension written at run time, whose page is served
on a free port. They run in the parts of the E2E suite, and need none of its servers:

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
