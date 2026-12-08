# The dev loop and the E2E suite

Why the playground is a React app, what a cold Vite cache does to CI, and the four defects the
browser suite has already caught. Each section opens with the rules an agent needs before
it writes a spec, in short; the reasoning behind them follows.

## The dev loop

**`pnpm dev` starts both halves. The ports are fixed, and these are them:**

|                         |                                            |
| ----------------------- | ------------------------------------------ |
| `http://localhost:5177` | the playground page                        |
| `http://localhost:8788` | the worker, on a PostgreSQL in its process |

`8788` and not `8080`: 8080 is the container's port, and something is usually already sitting on it
on a developer's machine. `/tf` and `/tfp` read these numbers from here rather than probing.

- **The worker of `pnpm dev` is `apps/worker/src/dev-worker.fixture.ts`** (FRU-223): the server of
  `main.ts`, on a PostgreSQL in the process (PGlite), with no Docker and no variable. It applies the
  migrations, makes one workspace and one site, `playground`, at `http://localhost:5177`, and starts.
  A worker with a database serves the sites of its workspaces and nothing else, so that site is what
  `FRUITBACK_CLIENTS` was. Sites, sessions and accounts are in that database, and all of it dies
  with the process: `node --watch` starts an empty one at each edit of the worker.
- **`FRUITBACK_DEV_DATABASE=pglite` is the switch, and production refuses it.** The fixture sets it;
  `readConfig` then takes the database of the process in place of `FRUITBACK_DATABASE_URL`. Under
  `NODE_ENV=production` the worker answers `503` on `/health` and names the variable, as for
  `FRUITBACK_STORE=memory`, and the job `docker image` starts the image with it to see that
  ([image.md](image.md)). The image holds neither the fixture nor PGlite. A process that has the
  switch and was not started by the fixture opens no connection: its address is a host of
  `.invalid`, and the first call says to start `pnpm dev`.
- **The notes of the dev loop stay on `linear-memory.ts`** (`FRUITBACK_STORE=memory`, the default of
  the fixture), so the whole loop — capture, issue, pins coloured by state — runs with no API key
  and writes to nobody's workspace. That store gives a new note the next state of a workflow, a
  reply on every third one and a link: what a site with a Linear connector shows, and what the
  store of the database does not (its notes have one stage, no reply and no link). Eight specs of
  the widget read those (measured: with the notes in the database, 173 specs pass and those 8
  fail). `FRUITBACK_STORE=postgres pnpm dev` keeps the notes in the database instead. `/health`
  answers `{ ok: true, store: 'memory' }`. It is
  **not** a mock: an issue is stored as the description `buildIssueDescription` produces and read
  back through the same `toNoteIssue` as production, so a broken round trip breaks the playground
  too. `FRUITBACK_FAKE_LINEAR=1` is the older spelling of that store: see _Which store, and who
  validates it_ ([worker.md](worker.md)).
- **`POST /__dev/pair` answers a pairing code for the workspace**, with its link. The `pair`
  command is another process, and cannot write in a database that lives in the worker. The route is
  in the fixture, not in the worker. The session is the owner's, or with **`person`** (an address
  `@fruitback.test`) the one of a member of that address, made at its first call (FRU-734). The specs
  of the side panel pair a new member each time (`paired` of `e2e/side-panel.ts`): « To check » lists
  the notes of its reader on the whole site, and every spec writes on the site `playground`, so with
  the owner's session it would count the notes another spec, or a try before a retry, marked done. **The fixture listens on `127.0.0.1`** unless `HOST` says
  otherwise: that route gives a session to whoever can reach it (raised in review). `FRUITBACK_DEV_VISIBILITY=members` makes the site one that
  only a session of the workspace reads. Such a site is « Members only », the default of a site
  since FRU-330; **`POST /__dev/writers` `{ writers }`** sets who may leave a note on it, and a spec
  about « Anyone on the page » says so there rather than reading the default
  (`noteWriters` of `e2e/worker-sessions.ts`, reset after each spec of `extension.spec.ts`).
- **The playground is a React app on purpose, and it is the only place three things are true.** The
  widget mounts in an effect, so it arrives _after_ hydration. A client-side navigation changes the
  page identity with no page load to notice it. And `source` finally has a fiber to read, which is
  the half of a note that says _which component_ a note is about. Each of those found a real defect
  the moment it first ran — see below.
- **A re-render used to be invisible to the widget**, and the playground re-resolved by hand because
  the host had caused it and therefore knew. A client's app cannot know, so FRU-21 moved that into
  the overlay: `fruitback.tsx` now only _reports_ what the widget decided, through `onResolve`. The
  proof that the gap is really closed is that deleting the manual call left `reanchor.spec.ts` green
  — and that restoring the old overlay makes all three of its specs fail.
- The toolbar and `fruitback.tsx` are **scaffolding, not the product** — FRU-3/493 replace the
  capture UI, FRU-11 replaces the re-anchoring. Do not grow features there; grow them in
  `packages/widget`.
- `apps/playground/.react-router/` is typegen, regenerated on dev and build. It is ignored, not
  committed.

## The git hooks (FRU-172)

### The rules, in short

- **`pnpm install` points git at `.githooks/`**, through the `prepare` script of the root:
  `core.hooksPath` is `.githooks`. There is nothing else to do, and no dependency: two shell scripts.
  - **`pre-commit` checks the format and the lint of the staged files**, with `oxfmt --check` and
    `oxlint`. It changes no file.
  - **`pre-push` typechecks and tests the packages that the branch changes**, against `main` of the
    remote, with `nx affected`. A file that no package owns runs the tests of the worker too: its
    guard tests read the documents, the workflows and the specs.
- **`pre-push` runs two test files at a time.** It sets `FRUITBACK_TEST_CONCURRENCY` to 2 when the
  variable is not already set. The `test` script of each package passes it to `node --test` as
  `--test-concurrency`, before the files; the `vitest.config.ts` of the worker gives it to
  `maxWorkers`. CI does not set it, so there both use every core but one. `githooks.test.ts` fails
  on a package that does not pass it, and on a workflow that sets it.
- **`pre-push` starts Nx, and so every test, without the variables of git that name a repository.**
  Git gives a hook `GIT_DIR`. With it, a `git` that a test starts in a temporary directory works on
  the repository that pushes. `githooks.test.ts` runs the function of the hook that removes them.
- **CI is the gate. A hook only says it sooner.** `--no-verify` skips either one.
- **The path is relative, so a worktree runs the hooks of its own branch.** The setting is in the
  configuration of the clone, which every worktree shares: one install sets it for all of them. A
  branch that holds no `.githooks/` runs no hook. A worktree needs its own `pnpm install`: without
  it the hook says so and stops.
- **The `prepare` script passes where the repository is not.** pnpm runs it with a `--filter` too,
  and the three Dockerfiles install from the manifests alone. So the script runs the installer only
  when the file is there, and `githooks.test.ts` runs it in an empty directory.
- **pnpm does not run `prepare` when it has nothing to install.** A clone that was already up to
  date gets its hooks at its next install that installs something, or from `pnpm prepare`.
- **A hook that is not executable does not run.** Git prints a hint and the commit passes.
  `githooks.test.ts` fails on it.
- **A test starts `git` through `git.fixture.ts`, which removes the variables `GIT_*` first.**
  `pre-push` runs the tests with `GIT_DIR` set to the worktree that pushes, and a `git` started in a
  temporary directory works on that repository. `git-fixture.test.ts` plants the `GIT_DIR` of a
  hook, and fails on another file that starts git.

### The reasons, and the history

- **Two scripts, and no manager of hooks.** A manager is a dependency whose work here is one
  `git config`. This repository takes a dependency when it has measured that it needs one.
- **What each hook stops was planted, in a clone made for it** (2026-10-11). `pre-commit` refused
  an unformatted file of a package, one whose name holds a space, an unformatted table of a
  document, a nested ternary, and a global `fetch` in `packages/widget/src`, which is a rule
  `.oxlintrc.json` gives to one directory. It let pass a clean file, a deletion alone, a file of
  `design/`, and a clean staged file beside an unformatted one that was not staged. `pre-push`
  refused a type error in a test of the worker, a failing test of `packages/shared`, and a
  `CLAUDE.md` past its budget. `--no-verify` passed the same commits.
- **The times, on a machine of 10 cores at a load average of 14.** `pre-commit`: 0.2 to 0.4 s.
  `pre-push`: 8 s for a branch that changes one application, 22 s for one that changes
  `packages/shared` and so every package, both with an empty cache of Nx; 1.5 s for the same tree
  a second time.
- **`node .githooks/install.mjs` as the `prepare` script failed every image build** (measured in a
  directory that holds what a Dockerfile copies: `Cannot find module`, exit 1, for each of the three
  filters). The `docker image` job would have said so after the push. The script now looks for the
  file first. An installer that throws still fails the install: only its absence passes.
- **« Already up to date » runs no script** (measured on pnpm 11.16.0, with a `prepare` and a
  `postinstall` added to the root). A fresh clone and a fresh worktree run it.
- **`pre-push` compares with `main` of the remote, not with the last push.** A push that skipped
  the hook must not hide its commits from the next one. Nx replays what did not change, so the
  comparison costs nothing on a second push.
- **Both hooks read the working tree.** `pre-commit` checks a file staged in part as a whole.
  `pre-push` checks a ref only when it is the commit that is checked out, and says so for another
  one. What is not committed is part of what it checks.
- **The bounds on `pre-push`**: two typechecks at a time, one package of tests at a time, two test
  files at a time, and no daemon of Nx. Without the last one, `node --test` ran the files of a
  package on every core but one, on a machine that ten sessions share. `NODE_OPTIONS` refuses
  `--test-concurrency` (measured), so the variable goes through the script of each package. Node
  ignores the option after the files: four files of 300 ms took 0.43 s with `--test-concurrency=1`
  after them, and 1.58 s with it before them (measured on Node 25.8.1).
- **What the bound of two costs, and what it frees** (2026-10-11, 10 cores, load average 9 to 18,
  nothing replayed from the cache of Nx). The tests of the worker, 1,096 of them: 9 processes at
  once and 23 to 26 s without the bound, 2 processes and 28 to 29 s with it, for 81 to 87 s of
  processor against 69 s. The whole hook for a branch that changes every package, typechecks
  included: 55 s with nine files at a time, 71 s with two, for 202 s of processor against 171 s.
- **A test under `pre-push` saw `GIT_DIR`, and one changed the clone with it** (2026-10-11). Its
  `git init`, in a temporary directory, re-initialised the repository that pushed, and git wrote
  `core.bare = true` to the configuration that the clone and its worktrees share. Measured after
  the change, with a test planted to write what it sees: under a hook that is given `GIT_DIR`, the
  test reads none. Nx finds the repository from the directory it runs in, as it does outside a
  hook. A repository whose directory is given by hand, with `--git-dir`, is not found that way:
  push it with `--no-verify`.
- **The installer leaves another `core.hooksPath` as it is**, and says where the hooks are.
- **In a French shell, `pre-push` stopped a branch that changes the widget** until its four tests
  stopped reading the locale (see [conventions.md](conventions.md)).
- **A test under `pre-push` changed the clone that ran it** (2026-10-11, a commit of #148 that was
  not pushed). Its `git init`, in a temporary directory, re-initialised the repository of `GIT_DIR`.
  Git guessed that repository bare, because its path does not end in `/.git`, and wrote
  `core.bare = true` to the configuration that the clone and its worktrees share: `git status` failed
  in the clone. The two commits of the test went on the branch being pushed. A worktree reads
  `core.bare` as false and went on. Reproduced in a clone made for it, then held by a test. The
  scan of `git-fixture.test.ts` reads the text: it sees a direct call, and not a name held in a
  variable, nor a script that a test starts.

## The E2E suite

### The rules, in short

`pnpm e2e` (Playwright, `e2e/`) starts both servers itself and runs its specs against Chromium. It
builds `dist` first, because `package.spec.ts` loads the real file.

- **Assert on what you measured, never on a second measurement.** Poll until a value satisfies the
  check and keep _that_ value: a computed colour read mid-transition is the interpolated one (which
  Chromium serializes in another colour space), and the composer clears its confirmation 1.1s after
  showing it. Synchronise on the planted identifier (`sendNote`, `plantPin` of `e2e/pin.ts`), not on
  a pin count and not on the status line. The old pins are still in the DOM while the new set is
  being fetched, so counting races. The status line has two writers, and the widget's « 1 pin »
  can land after « planté · … »: 4 runs out of 80 of `attribution.spec.ts` under load (FRU-186).
- **Each run of a spec has a page of its own**, a retry and each `--repeat-each` repetition
  included (`caseOf` of `e2e/pin.ts`). The worker's store lives for the whole run. A flaky spec is
  measured with `--repeat-each 20 --workers 1`.
- **On CI, a test that passes only on its retry keeps the trace of its first run** (FRU-737).
  The config records that run with `retain-on-first-failure`, and `tools/ci/e2e-flaky.ts` reads the
  `json` report. The part stays green, and its artifact `playwright-report-<part>` is kept as for a
  failed part. Open the trace with `npx playwright show-trace <trace.zip>`. Before, only a failed
  part kept its traces, and `on-first-retry` recorded the retry, which passed: FRU-736 read the first
  error again in 30 logs of jobs.
- **An absence needs a control.** The no-rule spec then adds the rule and sees the widget; the token
  search fails unless it finds a token in both storage areas. A spec that counts zero proves nothing alone.

### The reasons, and the history

- It exists for the two things happy-dom cannot vouch for: a **real selector engine** and **real
  layout**. Everything else stays in `node --test`, which is where it is faster and clearer.
- Specs share one worker process, so each captures on **its own page URL** (`/?case=…`) — the note's
  page identity is what keeps them apart. There is no reset between specs.
- **A cold Vite cache is the difference between your machine and CI.** Vite binds its port — so it
  answers Playwright's readiness probe — before it has optimized dependencies, and it discovers most
  of them only when a browser asks for the module graph. The first navigation then triggers a
  re-optimization, in-flight requests return `504 (Outdated Optimize Dep)`, and the page reloads
  underneath the running spec. `optimizeDeps.include` is **not** enough on its own (React Router
  optimizes its SSR environment separately); the guarantee is `e2e/warm-up.ts`, a `globalSetup` that
  loads the app once before anything is measured. Reproduce the CI condition with
  `rm -rf apps/playground/node_modules/.vite`.
- **Assert on colours by polling, not by reading once.** A design system animates its own colours,
  and a computed style read mid-transition is the interpolated value — which Chromium serializes in a
  different colour space (`oklab(…)` where the resting declaration says `oklch(…)`). The same colour,
  a different string. `e2e/host.spec.ts`'s test:`the widget cannot restyle the page either` is the
  instance.
- **The rule generalises past colour: assert on what you measured, not on a second measurement.**
  Anything the widget takes away by itself has the same shape — the composer clears its confirmation
  1.1s after showing it, so waiting for `harvested` and _then_ reading the Shadow root again is two
  round trips with a deadline between them. Poll, and keep the value that satisfied the poll
  (FRU-36). Measured: the two-step form fails once 1.5s passes between the steps.
- It has already earned its keep four times: the browser caching `GET /feedback` and serving the
  widget its own stale answer right after planting a pin; `domPath` resolving cleanly onto the
  neighbouring card; React 19's `useId` format accepted as a stable id; and the fiber walk throwing on
  the `null` owner React ends every tree with, which stopped a click from planting anything at all.

## The published code against this worker (FRU-460)

### The rules, in short

- **`pnpm e2e:published` runs the last published npm packages and the last released extension
  against the servers of this commit.** `e2e/published/fetch.ts` takes `fruitback`,
  `@fruitback/widget` and `@fruitback/element` at the `latest` tag of npm, and the archive for Chrome
  of the latest GitHub release (the one `release-extension.yml` gives to the stores). Both are
  public: no token. The archive is checked against the SHA-256 that the GitHub API gives for it,
  and the npm packages installed must all carry the version asked for; `versions.json` keeps both.
  `playwright.published.config.ts` runs the specs `e2e/published/*.published.ts`
  on the servers of `playwright.config.ts`.
- **What it covers:** the three ways of the README to put the widget on a site (the snippet,
  `import { init } from 'fruitback'`, the tag of `@fruitback/element`), and the extension in private
  mode and in team mode (a pairing code, then the relay). Each one sends a note and reads it back
  after a reload. Not covered: `@fruitback/react`, the sign-in of the extension with the console,
  Firefox.
- **The workflow `published.yml` runs it, not `ci.yml`**: after each merge to `main`, every night
  at 04:41 UTC (a release changes what it fetches with no commit here), by hand with a version to
  pin (`npm`, `extension`), and on a pull request that changes the suite. A red run on `main` means
  that the worker of `main` breaks a client that people have: fix the worker, or publish a client
  that follows it before the worker is deployed.
- **The pull request of a version runs these specs against the extension it releases** (FRU-612).
  When a pull request moves the version of `apps/extension/package.json` (`tools/ci/extension-release.ts`),
  `published.yml` builds the archive as `release-extension.yml` does (`pnpm --filter
  @fruitback/extension zip`) and gives it to `fetch.ts` with `FRUITBACK_PUBLISHED_EXTENSION_ARCHIVE`.
  A word of the extension that changed fails there, and the person who releases fixes the spec in
  that pull request. Before, the spec passed until the release, then failed on every commit of
  `main` for two days (FRU-555, 0.7.0). The npm packages stay the `latest` ones. Between the merge
  of that pull request and the archive attached to the release, a run of `main` tests the new spec
  against the old release.
- **These specs drive the published interface with its own words**, and not with the helpers of
  `extension.ts` that click through the popup and the options page: those follow `main`. A release
  that changes these words changes these specs.
- **The published extension resolves no name but `localhost`** (`--host-resolver-rules`): it holds
  the address of the real Cloud, and a run must not reach it.

### The reasons, and the history

- **Not on every pull request.** The CI of a pull request has a budget of 4 minutes, and it took 8
  to 9 minutes in October 2026. This job boots the four servers of the E2E suite again. Measured on
  2026-10-28 on a Mac: fetch 6 s, the five specs 35 s with the servers. A change that breaks a
  published client is then found at the merge, before a release of the worker, and not before the
  merge.
- **The control.** With `issues` renamed `notes` in the answer of `GET /feedback`, the five specs
  fail, each on the pin that the published widget no longer draws (measured on 2026-10-28).
- **The archive of the release, not the store.** A store serves the archive it was given after a
  review, which can take days: for a short time, people may have the version before. The GitHub
  release holds the same file, with no key; a download from the stores was not tried.

## The extension under Playwright (FRU-45)

### The rules, in short

- **A new spec of the extension uses the e2e tool of the extensions** (`tools/ext-e2e`, FRU-740):
  the popup, the side panel, the options page, the storage, the badge, host access and the life of
  the service worker, in Chromium, and the popup and the options page in Firefox. Its guide is
  [tools/ext-e2e/README.md](../../tools/ext-e2e/README.md), and its decisions are in
  [The e2e tool of the extensions](#the-e2e-tool-of-the-extensions-fru-740). `e2e/extension.ts`
  loads the extension through it, so the rules below still hold for the specs that use it.
- **`extension.spec.ts` loads the built extension into a real Chromium** (FRU-45), and `pnpm e2e`
  builds it first. The fixture launches `channel: 'chromium'`: the headless shell Playwright uses by
  default loads no extension (measured). Automation cannot answer a host permission prompt, so it
  loads a **copy** whose manifest declares the playground and both workers. The shipped manifest still asks for
  nothing at install, and the no-rule spec runs with that grant.
- **Each worker of the suite is the worker of development** (`dev-worker.fixture.ts`, FRU-223): a
  database in its process, one workspace, the site `playground`. No spec reads `FRUITBACK_CLIENTS`
  or a session file. A spec mints its pairing code with `mintPairing` of `e2e/extension.ts`, which
  asks `POST /__dev/pair` of the worker that will take the code; the `pair` command has its tests in
  `cli.test.ts`, and the job `docker image` runs it in the image. The suite never reuses a worker
  already on its port. Stop `pnpm dev` before `pnpm e2e`.
- **The team spec pairs with a second worker on `8789`, whose site is read by members only**
  (`FRUITBACK_DEV_VISIBILITY=members`): on a site that everyone reads, a pin read back proves
  nothing about the relay, because the page could read it with no credential. **Its notes are in
  its database** (`FRUITBACK_STORE=postgres`), so the suite writes and reads a note through the
  store of the database in a browser; the first worker keeps the Linear in memory, for the specs
  of the widget.
- **`e2e/bench.ts` is the bench of the extension** (FRU-426): a worker of its own on a free port, a
  Linear connector to a fake Linear, and the click on the icon through `Extensions.triggerAction`.
  `extension-bench.spec.ts` drives it, and `pnpm ext:bench` keeps one open. See « The bench of the
  extension » in [extension.md](extension.md).

### The reasons, and the history

`e2e/extension.spec.ts` loads `apps/extension/.output/chrome-mv3`, which `pnpm e2e` now builds, into a
persistent Chromium context. Measured on Chromium 151 before the specs were written:

- **The headless shell loads no extension.** With `--load-extension`, no service worker started in 10
  seconds. The full Chromium in its new headless mode (`channel: 'chromium'`) started one at once.
- **A permission prompt cannot be answered from automation.** `permissions.request` from the service
  worker rejects with `This function must be called during a user gesture`. From an extension page,
  inside a click, it stays pending, and `permissions.contains` stays false.
- **A host permission in the manifest is granted at load.** A copy of the build with
  `host_permissions` for `http://localhost:5177/*` and `http://localhost:8788/*` answers `contains`
  true for both origins and false for any other. The fixture's copy now adds `http://localhost:8789/*` too, for
  the team-mode worker. The fixture loads that copy, so the options page and
  the popup ask and get an answer at once. The grant alone mounts nothing: the no-rule spec has it.
- **`registerContentScripts` does not throw for an origin the extension does not hold.** It resolved.
  `background.ts` said it throws. The comment now says what was measured, and the
  `permissions.contains` check stays.

What the specs rest on:

- **The site is `/?case=…&widget=off`**, the playground without its own widget. The parameters are in
  canonical order, so the stored notes are read with the raw URL. They are read from Node, so the
  page's own requests to the worker can be counted.
- **Team mode needs a site that ships a dormant widget**, and the playground has none. The spec
  mounts the built IIFE as such a site does: on `fruitback:extension`, with
  `window.fruitbackExtension.transport`.
- **Team mode runs against a second worker, on `8789` with `FRUITBACK_READ=authenticated`.** On the
  suite's `public` worker the reload would show the pin even if the relay sent no `Authorization` on a
  read, so the spec first asserts an anonymous read of that page answers `401`. Both workers share the
  session file, so the `pair` command needs no port.
- **The popup acts on the active tab of its window.** In a tab of its own it describes itself, so the
  spec opens it behind the site with `tabs.create({ active: false })`.
- **The two searches read different things.** `addScriptTag({ path })` puts the widget code in the
  DOM, and that code names the `Authorization` header. So the header search reads the bridge
  messages only. The token search reads everything the page can reach, and fails unless it finds a
  stored token in both `local` and `session`.
- **A select inside a label takes the chosen option into its name**, so the options page's mode field
  is found by `/^Mode/`.

Each guard was run against a mutant, and each mutant failed a check:

| Mutant                                                    | Failed on                           |
| --------------------------------------------------------- | ----------------------------------- |
| `registration.ts` registers the page script in `ISOLATED` | the stored note has no `source`     |
| a stored token written to the page's `localStorage`       | the token search                    |
| the site's widget mounted with no `transport`             | `reporter` is not `verified`        |
| `relay.ts` sends no `Authorization` on a GET              | the pin read back through the relay |
| the rule added before the no-rule assertions              | a widget host on the page           |
| `page.content.ts` declares `world: 'ISOLATED'`            | `worlds.test.ts`, not the spec      |

The spec passed on the last one, and that is not a weak spec. A script registered at runtime takes its
world from `registerContentScripts`, so the `world` in the entrypoint does not reach the browser.
`worlds.test.ts` finds the main-world files by that declaration, so it is the check that fails.

## The e2e tool of the extensions (FRU-740)

### The rules, in short

- **The tool lives in `tools/ext-e2e`**, in this repository, and its API names nothing of Fruitback:
  a site, a person and a worker come from the spec. It can leave the repository later. Its fixture
  `ext` (FRU-762) loads a copy into a new profile and hands over the popup, the side panel
  (FRU-763), the options page, the storage and the badge; `e2e/extension.ts` loads through it, and
  its `extension` is an `Ext`.
  `tools/ext-e2e/README.md` is its guide.
- **New specs of the extension use the tool. The 66 specs that exist move to it when a ticket
  touches them.** Nobody rewrites them in one go.
- **The real popup and the side panel are opened by `Extensions.triggerAction`**, the click on the
  icon. The Chromium of CI has it: measured on Chromium 156 (Playwright 1.64.1), and the tests of
  the tool pass on Chromium 159 (Playwright 1.65.1), the image of CI since FRU-766. The popup in a
  tab stays as the fallback for a Chromium that lacks it, and the spec knows which one it got.
- **Playwright hands over neither surface as a `Page` on its own context.** A second connection does:
  `chromium.connectOverCDP` on the port of the same browser (`--remote-debugging-port=0`, the port is
  in `DevToolsActivePort` of the profile). It lists only the targets that exist when it connects:
  connect after the popup opens.
- **The storage of the extension goes through `Extensions.getStorageItems` and `setStorageItems`
  on a target of the extension** (its service worker, or one of its pages), never on the session of
  the browser.
- **Host access changes during a spec through the API of `chrome://extensions`**
  (`chrome.developerPrivate`), and only for a host that the copy of the manifest declares:
  `ext.grant()`, `ext.revoke()`, and the refusal mode `extRefuseHosts` (FRU-764). The extension
  receives `permissions.onRemoved` and `onAdded`. Nothing answers the browser's prompt: grant first,
  then click.
- **Never `runtime.reload` an extension loaded with `--load-extension`.** It does not come back.
  The service worker stops and wakes through the `ServiceWorker` domain of CDP instead
  (`ext.stopWorker()`, `ext.wakeWorker()`), and an alarm fires on demand (`ext.fireAlarm()`,
  FRU-765).
- **Firefox is driven through WebDriver BiDi, not through Playwright** (FRU-766): `extFirefox`, or
  `launchFirefox()`, starts the Firefox of `@playwright/test` with `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1`,
  installs the copy and hands over its pages as `FirefoxPage`s: popup and options in a tab, a real
  click, a capture. Firefox is not a priority: no job of its own, one spec file in the parts of the
  E2E suite. Safari stays outside the automation: a smoke test of its Xcode build and a checklist a
  person plays stand in for it (FRU-767,
  [extension.md](extension.md#the-smoke-test-of-the-xcode-build-fru-767)).

### What the tool holds, and what it does not promise (FRU-768)

Steps 2 to 7 are done (FRU-762 to FRU-767, and FRU-778). Each line names the version it rests on.
« Measured » is a spike or a throwaway script, with its timings; « tested » is the test of the tool,
in `e2e/ext-e2e.spec.ts` or `e2e/ext-e2e-firefox.spec.ts`, passing there. Chromium 156 is the one of
Playwright 1.64.1, Chromium 159 and Firefox 159 those of Playwright 1.65.1, the image of CI since
step 6.

| Surface                                             | Chromium, the fixture `ext`    | Firefox, the fixture `extFirefox`                              |
| --------------------------------------------------- | ------------------------------ | -------------------------------------------------------------- |
| A new profile and a copy of the build per test      | measured on 156, tested on 159 | tested on 159                                                  |
| The real popup, by the click on the icon            | measured on 156, tested on 159 | not promised: the popup page in a tab, with no `activeTab`     |
| The popup page in a tab                             | measured on 156, tested on 159 | tested on 159                                                  |
| The popup the extension opened (`action.openPopup`) | tested on 156 and 159          | not promised: throws                                           |
| The side panel as a `Page`                          | measured on 156, tested on 159 | not promised: throws; the page of the sidebar opens in a tab   |
| The options page                                    | tested on 156 and 159          | tested on 159                                                  |
| A real click, a capture                             | Playwright's own `Page`        | measured and tested on 159; refused on 157                     |
| The storage, through the browser                    | measured on 156, tested on 159 | not promised: throws                                           |
| The badge                                           | measured on 156, tested on 159 | not promised: throws                                           |
| Host access given and withheld during a spec        | measured on 156, tested on 159 | not promised: throws; a host of the copy is granted at install |
| The refusal at launch                               | measured on 156, tested on 159 | not promised: the option throws                                |
| The worker stopped and woken, an alarm fired now    | measured on 156, tested on 159 | not promised: throws (Firefox runs an event page)              |

The guide of each surface, with an example and what it does when the browser does not allow it, is
[tools/ext-e2e/README.md](../../tools/ext-e2e/README.md).

What the tool does not promise:

- **Safari.** No driver loads an extension there. The smoke test of the Xcode build and the
  checklist that a person plays stand in for it (step 7, FRU-767,
  [extension.md](extension.md#the-checklist-in-the-real-safari-before-a-release-fru-767)).
- **In Firefox: the side panel, the badge, the storage, host access during a spec, the worker and
  the alarms, and the real popup.** WebDriver BiDi has no command for them (read in its
  specification, not measured); each call throws and says what to do instead, tested on Firefox 159. No job of its own for Firefox (decision 2).
- **An answer to the browser's prompt**, in either browser: give the access first, then click.
- **What the plan of the spec named and no step built**: the context menu, a helper that makes a
  call with no gesture, and a log of the requests of each surface. The routes of `ext.context` do
  not reach the real popup and the side panel, which are pages of a second connection.

### The decisions (2026-11-30)

The orchestrator answered the four questions of the ticket:

1. **Where the tool lives**: `tools/ext-e2e`, in the monorepo, with no dependency on Fruitback in
   its API, so that it can be taken out later.
2. **Firefox**: not a priority. It is measured in step 1, and nothing is promised.
3. **Migration**: as we go. New specs use the tool. The old ones move when a ticket touches them.
4. **The Chromium of CI**: keep the popup in a tab as the fallback, measure `triggerAction`, and
   raise Playwright in a ticket of its own if the measure is good. The measure below found that CI
   already has it: its image is `mcr.microsoft.com/playwright:v1.64.1-noble`, with Chromium 156.

### Step 1: the measures

Each measure is a run of a spike in `tools/ext-e2e/spikes/`: a probe extension that knows nothing of
Fruitback, written at run time (`probe.ts`), and one script per browser. Each measure prints one
line of JSON with what it saw.

```bash
node tools/ext-e2e/spikes/chromium.ts <output folder> [port]   # 30 s, headless
node tools/ext-e2e/spikes/firefox.ts <output folder> [port]    # 7 s, headless
```

Chromium ran on three platforms on 2026-11-30, with the same results except where the tables say so:

- macOS arm64, Chromium 156.0.8078.4, the one of `@playwright/test` 1.64.1;
- the image of the CI job `e2e-shard`, `mcr.microsoft.com/playwright:v1.64.1-noble`, Chrome
  156.0.8078.80, in x86_64 (the architecture of `ubuntu-latest`, under emulation) and in arm64.

Firefox ran on macOS arm64 with the Firefox of the same Playwright, 157.0.

#### `Extensions.triggerAction` in the Chromium of CI: it works

| What                                        | Measured                                                                                                    |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| The call, headless, with no flag            | the real popup opens, a target of type `page`                                                               |
| `--enable-unsafe-extension-debugging`       | not needed: the same result with or without it                                                              |
| The popup has `activeTab`                   | yes: `tabs.query` in it reads the address of the site, which only the click grants                          |
| 20 openings in a row, twice per run, 5 runs | 200 openings, 0 failures; medians 57 to 70 ms, at most 308 ms; the first opening of a browser 267 to 326 ms |
| In `context.pages()`                        | no                                                                                                          |

The comment of `e2e/bench.ts` that says the Chromium of CI has no `triggerAction` dates from
Playwright 1.58.2, and is no longer true.

#### The side panel as a `Page`: it works, through a second connection

| What                                                                           | Measured                                                 |
| ------------------------------------------------------------------------------ | -------------------------------------------------------- |
| `sidePanel.setPanelBehavior({ openPanelOnActionClick })`, then `triggerAction` | the panel opens, a target of type `page`                 |
| In `context.pages()`, or as a `page` event of the context                      | no                                                       |
| In `connectOverCDP(...).contexts()[0].pages()`                                 | yes, with the site and the blank tab                     |
| On that `Page`: a locator, `evaluate`, a click, a screenshot                   | each works                                               |
| The real popup on that connection                                              | a `Page` too, and a Playwright click in it works         |
| A popup that opens after the connection                                        | not listed by that connection; a new connection lists it |

`tabs.query` in the panel read no address of the tab, where the popup read one: the click that opens
the panel did not grant `activeTab` to the panel's page.

#### The storage through CDP: it works on a target of the extension

| The session the call goes to               | `getStorageItems` and `setStorageItems` answer   |
| ------------------------------------------ | ------------------------------------------------ |
| the browser (what was tried on 2026-11-28) | `No associated browser context.`                 |
| a page or the tab of the site              | `Extension not found.`                           |
| the service worker of the extension        | the data; a value set there, the worker reads it |
| a page of the extension (its options page) | the data                                         |

The flag `--enable-unsafe-extension-debugging` changes nothing. `Extensions.loadUnpacked` answers an
id, but no service worker starts within 2 s, and `getStorageItems` on that id answers `No associated
browser context.` The tool loads the extension by `--load-extension`, as today.

#### A host permission given during a spec: through `chrome://extensions`, not the prompt

| What                                                                                              | Measured                                                                                            |
| ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `permissions.request` in the real popup, no gesture                                               | `This function must be called during a user gesture`                                                |
| The same with `userGesture: true`                                                                 | pending after 5 s on macOS; on Linux the popup closes, as in Chrome when the prompt takes the focus |
| `runtime.reload` of the copy, its manifest rewritten or unchanged                                 | the extension is gone: `ERR_BLOCKED_BY_CLIENT`, no service worker                                   |
| `developerPrivate.reload`                                                                         | the same                                                                                            |
| Host in the copy's `host_permissions`, `updateExtensionConfiguration({ hostAccess: 'ON_CLICK' })` | `contains` false: the refusal path                                                                  |
| Then `addHostPermission`                                                                          | `contains` true                                                                                     |
| Then `removeHostPermission`, then `hostAccess: 'ON_ALL_SITES'`                                    | false, then true; each call 2 to 28 ms (28 under x86_64 emulation)                                  |
| The worker, during those four calls                                                               | `onRemoved`, `onAdded`, `onRemoved`, `onAdded`                                                      |
| An optional host (`optional_host_permissions`), the same calls                                    | no effect: `contains` stays false                                                                   |
| A request left pending, then `addHostPermission`                                                  | the request stays pending; `contains` turns true                                                    |
| A click on the same button after the grant                                                        | `granted` at once, with no prompt                                                                   |

The calls run in a tab of `chrome://extensions` of the test's own browser, with `page.evaluate`: it
is the state a person sets in « Site access ». The prompt itself is never answered here. Only a real
cursor on a real screen answers it: the Xvfb bench that Mathieu measured on 2026-11-28 (comment on
FRU-740), chosen for the full journey.

#### Firefox through WebDriver BiDi: it loads, it reads, it does not click

Playwright drives Firefox through its own protocol, which has no call for an extension. The spike
starts the same binary with `--remote-debugging-port` and speaks BiDi to it with Node's
`WebSocket`, in about a hundred lines.

| What                                                               | Measured on Firefox 157.0                                            |
| ------------------------------------------------------------------ | -------------------------------------------------------------------- |
| `webExtension.install` of a folder (`type: 'path'`)                | installed in 106 to 152 ms, no `.xpi` needed                         |
| `browsingContext.create`                                           | no answer in 15 s: the spike uses the tab Firefox opened             |
| The address of the extension                                       | fixed by the preference `extensions.webextensions.uuids`             |
| Navigate to `moz-extension://…/popup.html`, no flag                | refused: `not allowed in this context`                               |
| The same with `-remote-allow-system-access`                        | loaded; `script.evaluate` runs in it                                 |
| `permissions.request`, no gesture or `userActivation: true`        | `permissions.request may only be called from a user input handler`   |
| `input.performActions` (a real click) or `captureScreenshot` there | `The command does not support browsing contexts in privileged scope` |

On Firefox 158, Mathieu measured on 2026-11-28 that a real click works there, and that with
`extensions.webextOptionalPermissionPrompts` set to `false` it grants the host with no prompt.
Firefox 159 confirms it: see step 6.

### What changes in the plan

- `ext.popup()` opens the real popup by `triggerAction` and hands it over as a `Page` of a second
  connection. The tab stays as the fallback, and the spec reads which one it got.
- `ext.sidePanel()` is a `Page` the same way, and `inPanel()` with its JavaScript in strings goes.
- `ext.storage` stays in the plan, through CDP on the service worker. The comment of 2026-11-28
  removed it; it failed on the session of the browser only.
- `ext.grant()` and `ext.revoke()` work for the hosts the copy declares. Answering the prompt is not
  part of the tool.
- Firefox waits for a Playwright that ships Firefox 158 or later, then it is measured again. Done
  in step 6, on Firefox 159.

### Step 2: the package (FRU-762)

`tools/ext-e2e/src/` holds the package, and `e2e/ext-e2e.spec.ts` its tests, one per surface,
against the probe of the spikes. They are in `e2e/` so the parts of the suite run them, with no job
of their own; they need none of the suite's servers. Each test was run against a mutant of the tool,
and each mutant failed its test:

| Mutant of the tool                                 | Failed on                                                  |
| -------------------------------------------------- | ---------------------------------------------------------- |
| the popup always opened in a tab                   | the popup: `kind` is `tab`, and the popup reads no address |
| the options page guessed as `options.html`         | the options page: the probe declares `settings.html`       |
| the storage area always `local`                    | the storage: the session area holds the local items        |
| the badge read with no tab (the text of every tab) | the badge: `all` where the tab says `7`                    |
| no removal of the profile when the launch fails    | the launch: its profile stays in the folder                |
| the port read from `DevToolsActivePort` unchecked  | the popup: an `ENOENT` instead of the missing port         |
| the worker handed over before it is `activated`    | the launch: a slow probe misses `tabs.onActivated`         |

What the package rests on, measured on Chromium 156 (macOS arm64):

- **The grant of the click stays with its tab.** After the real popup closed, the popup page in a
  tab, on the same tab, still read the address of the site. A control of « no `activeTab` » opens
  on another tab.
- **`Extensions.getStorageItems` answers the values as they are stored**, objects included, and
  `setStorageItems` takes objects: the types of Playwright say strings, and are wrong there.
- **The worker reads the address of a tab only for a host the copy holds.** So `ext.badge()` finds
  the tab by its address, and refuses a tab it cannot read. It does not fall back on the active
  tab: bringing a tab to the front fires `tabs.onActivated`, which may change the badge.
- **The real popup is a new page target of the extension after the click**, found by its target id
  on the second connection. The connection closes with the popup.
- **Every launch adds `--remote-debugging-port=0`**, for that second connection: the specs of
  `e2e/extension.ts` run with it too.
- **Playwright lists the service worker before Chromium runs its script** (FRU-778). The script
  started up to 119 ms after the worker was listed, and until it runs the extension has no listener:
  the browser dropped the `tabs.onUpdated` of the first page of a spec, and the badge test of the
  time failed 3 times in 160 runs on 2 workers. The launch now waits until the worker is `activated`
  (its script ran, then `install` and `activate`): 0 failures in 240 runs of that test, then 650 runs
  of this file after FRU-765, and the other tests take the same time.

The move of `e2e/extension.ts` costs no time. Eight specs of the extension, on one worker of this
machine, twice each: 89.3 and 70.9 s before, 75.5 and 70.6 s after. On CI, the 181 spec files that
both runs measured took 3942 s of tests on `main` (run 47096144818) and 3865 s on the pull request
(run 47124496784); `ext-e2e.spec.ts` took 2.4 s there, with its first four tests.

The tickets of steps 2 to 8, in Linear: FRU-762 (the package: loading, isolation, popup, options,
storage, badge), FRU-763 (the side panel as a `Page`), FRU-764 (host access during a spec, and the
refusal path), FRU-765 (the service worker and the alarms), FRU-766 (Firefox, once Playwright ships
158 or later), FRU-767 (the Safari checklist and the Xcode smoke test) and FRU-768 (the guide).

### Step 3: the side panel as a `Page` (FRU-763)

`ext.sidePanel({ on })` hands over the real side panel as a `Page` of a second connection, as the
real popup is. `inPanel()` and `inTarget()` of `e2e/side-panel.ts`, which sent JavaScript in strings
through `Target.sendMessageToTarget`, are gone: the helpers take the panel's `Page`, read it with
`evaluate` and click it with locators. `axe` runs on it through `AxeBuilder`, in its legacy mode:
the other mode opens a blank tab for its last step, and the panel follows the active tab.

- **With no `open`, the tool opens nothing.** It waits for the panel that the spec opened through
  the extension (« Open sidebar » of the popup), so a button that opens no panel fails the spec.
- **`open: true` opens it by the click on the icon**: `sidePanel.setPanelBehavior({
  openPanelOnActionClick: true })`, `Extensions.triggerAction` on the tab of `on`, then the behavior
  read before is put back. The two specs of a site that its members read (FRU-729, FRU-735) opened
  `sidepanel.html` in a tab; they use the real panel now.
- **`popup({ on, via: 'opened' })` takes the popup that the extension opened itself**
  (`action.openPopup`, FRU-532), and clicks nothing.
- **A surface is a page target that Playwright's context does not list.** Measured on Chromium 156:
  the side panel is a target of type `page`, like a tab that shows the same address. Playwright's
  persistent context lists every tab and neither the panel nor the popup, so the tool excludes the
  target ids of the context's pages. Two surfaces at the same address (two windows) are refused.
- **The panel reads no `activeTab`**, measured in step 1: the click that opens it grants it to the
  popup only.

Each test of the package was run against a mutant, and each mutant failed it:

| Mutant of the tool                                     | Failed on                                                  |
| ------------------------------------------------------ | ---------------------------------------------------------- |
| the side panel opened in a tab                         | `runtime.getContexts`: no `SIDE_PANEL`                     |
| the behavior of the icon not put back                  | `getPanelBehavior`: `openPanelOnActionClick` stays true    |
| the popup of `action.openPopup` taken in a tab         | `tabs.getCurrent` in the page: a tab                       |
| a tab at the address of the panel counted as a surface | the tab is taken for the panel: no `SIDE_PANEL` was opened |

The move costs no time. The two files of the side panel, 15 tests, on one worker of this machine,
twice each: 158.4 and 161.0 s before, 157.8 and 158.0 s after. On CI, `side-panel.spec.ts` took
126.7 to 150.1 s and `side-panel-search.spec.ts` 57.1 to 65.8 s over five runs before the move
(`main` and the pull request of step 2).

### Step 4: host access during a spec, and the refusal (FRU-764)

`ext.grant(hosts)` and `ext.revoke(hosts)` give and withhold a host as « Site access » of
`chrome://extensions` does; `extRefuseHosts: true` (`refuseHosts` in `launch()` and in
`e2e/extension.ts`) withholds every host of the copy at launch, as « On click » does. Each call
waits until `permissions.contains` says the change happened.

- **Only a host the copy declares, written as in `host_permissions`.** Measured on Chromium 156:
  `addHostPermission` of a host the copy does not declare answers with no error and grants nothing;
  `removeHostPermission` of one fires `permissions.onRemoved` all the same; a narrower pattern than
  the declared one throws `Invalid host`. So the tool checks the host first, and its error names it.
- **`removeHostPermission` works from the start**, with every host granted: the host goes, the
  others stay. The spike had measured it only after `hostAccess: 'ON_CLICK'`.
- **The page of `chrome://extensions` opens behind the active tab** (`tabs.create` with
  `active: false`, from the service worker) and closes after the call: no `tabs.onActivated`
  fires. A tab opened by `context.newPage()` would come to the front, and the popup and the side
  panel act on the active tab.
- **« Screen 4 » of `popup-layout.spec.ts` runs on the refusal mode.** It faked a removed access
  with `127.0.0.1`, a host the copy did not declare; it now withholds `localhost:8788`, which the
  copy declares, and a new test gives it back, then clicks « Allow access again »: the request
  answers at once, with no prompt.

Each test of the package was run against a mutant of `access.ts`, and each mutant failed it:

| Mutant of the tool                                    | Failed on                                                 |
| ----------------------------------------------------- | --------------------------------------------------------- |
| any host accepted, declared or not                    | the undeclared host: no error that names it               |
| the refusal mode withholds nothing                    | the refusal: the extension still holds the hosts          |
| `revoke` that calls `addHostPermission`               | the withdrawal: the extension still holds the host        |
| the page of `chrome://extensions` opened in the front | the withdrawal: `tabs.onActivated` fired during the grant |

### Step 5: the service worker's life, and the alarms (FRU-765)

`ext.stopWorker()`, `ext.wakeWorker()`, `ext.restartWorker()` and `ext.fireAlarm(name)`. A spec
tests what the extension keeps and loses between two runs of its worker, and an alarm with no wait
for its time. Measured on Chromium 156 (macOS arm64), with the probe, 3 runs each unless said:

| What                                                                             | Measured                                                                       |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `ServiceWorker.stopWorker(versionId)`, from a session of a page of the extension | the target goes in 12 to 14 ms                                                 |
| `ServiceWorker.startWorker(scopeURL)`                                            | a new run of the script answers in 2 or 3 ms                                   |
| `Target.closeTarget` on the worker's target                                      | stops it in 12 ms; but not once `startWorker` started it, even after `disable` |
| A message from a page of the extension (`runtime.sendMessage`)                   | wakes it in 0 to 5 ms (the probe listens to `onMessage`)                       |
| The load of a page of the extension, nothing sent                                | wakes it within 500 ms; `ServiceWorker.enable` alone does not                  |
| Nothing at all                                                                   | still stopped after 2 s; and a running worker was not stopped in 40 s idle     |
| Playwright's `Worker` after a wake                                               | the same object, and it answers from the new run; while stopped, no answer     |
| `storage.session` after a stop                                                   | kept; what the worker held in memory is gone                                   |
| An alarm created again with `when: Date.now()`, on a stopped worker              | `onAlarm` runs 3 to 8 ms after, in a worker it woke                            |
| The same on a running worker                                                     | 983 to 999 ms after; the first alarm of a new browser fires at once            |
| The alarm after it fired                                                         | its period stays, its next time is one period after the fire                   |

- **Stop and wake through the `ServiceWorker` domain, never `closeTarget`**: a worker that
  `startWorker` started does not stop on `closeTarget`.
- **The page that drives it is `manifest.json` of the extension**, opened in the background with
  `Target.createTarget` and closed after the call: it has `chrome.alarms` whatever pages the
  extension ships, and no tab comes to the front. Its load wakes a stopped worker, so after
  `stopWorker()` a `fireAlarm()` finds the worker running: the measure above, from a page already
  open, is what shows that an alarm alone wakes it.
- **`fireAlarm` changes the alarm**: it is created again at now with its period, so its next time
  moves to one period after now. It waits until the browser fired it (a one-time alarm is gone, a
  periodic one has its next time); what the extension does then, the spec polls.

Each test of the package was run against a mutant of `lifecycle.ts`:

| Mutant of the tool                              | Failed on                                                      |
| ----------------------------------------------- | -------------------------------------------------------------- |
| `stopWorker` that stops nothing                 | the stop: its target never goes                                |
| `fireAlarm` that drops the period               | the second fire: the one-time alarm is gone                    |
| the page of the extension opened in the front   | the stop: no page of it is found among the background tabs     |
| `fireAlarm` that returns before the alarm fired | the next time of the alarm, read when the call returns         |
| `wakeWorker` that does not call `startWorker`   | passes: the load of the tool's page wakes the worker, measured |

### Step 6: Firefox through WebDriver BiDi (FRU-766)

Playwright 1.65.1 ships Firefox 159 and Chromium 159; the repository and the image of CI moved to
it. The spike `tools/ext-e2e/spikes/firefox.ts` ran again on Firefox 159.0, macOS arm64, on
2026-12-08:

| What                                                                 | Firefox 157.0                                            | Firefox 159.0                                                |
| -------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------ |
| `webExtension.install` of a folder                                   | 106 to 152 ms                                            | 106 to 115 ms                                                |
| `browsingContext.create`, headless                                   | no answer in 15 s                                        | no answer in 15 s                                            |
| `browsingContext.create` with `background: true`                     | not measured                                             | a tab, behind the active one                                 |
| Navigate to `moz-extension://…`, flag `-remote-allow-system-access`  | loaded                                                   | refused: `not allowed in this context`                       |
| The same with the variable `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1`        | not measured                                             | loaded; `script.evaluate` runs in it                         |
| A page the extension opened itself (`tabs.create`), with no variable | not measured                                             | every command refused: `System access is required`           |
| `input.performActions` (a real click) on a page of the extension     | `does not support browsing contexts in privileged scope` | works: its handler can call `permissions.request`            |
| `browsingContext.captureScreenshot` there                            | the same refusal                                         | works                                                        |
| `permissions.request` from `script.evaluate`, `userActivation: true` | `may only be called from a user input handler`           | the same                                                     |
| After the real click, prompts on                                     | —                                                        | the prompt stays: `permissions.contains` is `false`          |
| After the real click, `webextOptionalPermissionPrompts=false`        | —                                                        | granted, with no prompt                                      |
| A host in `host_permissions` of the copy                             | not measured                                             | granted at install                                           |
| `--remote-debugging-port 0`                                          | not measured                                             | a free port, printed as `WebDriver BiDi listening on ws://…` |

What the driver (`tools/ext-e2e/src/firefox.ts`) does with it:

- **It starts Firefox with `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1`** and `--remote-debugging-port 0`,
  and reads the address that Firefox prints: no fixed port, so the workers of a run do not meet.
- **The pages of the extension open in new tabs**, by `browsingContext.create` with `background:
  true`, then `navigate`. Firefox gives each extension a random uuid; the preference
  `extensions.webextensions.uuids` of the profile fixes it, so `extFirefox.origin` is known before
  the install.
- **`extensions.webextOptionalPermissionPrompts` is `false`** in the profile: a host that the
  extension asks for after a real click is granted. Nothing answers a prompt.
- **A `FirefoxPage` is not a Playwright `Page`**: `goto`, `click`, `textContent`, `evaluate`,
  `screenshot`, `close`. `evaluate` sends its function as text, with its argument as JSON: a closure
  does not reach the page.
- **What BiDi does not reach throws, and says so**: the real popup (`via: 'opened'`), the sidebar,
  the badge, `grant` and `revoke`, the worker and the alarms (Firefox runs an event page), and the
  storage through the browser.
- **The spec runs in the parts of the E2E suite** (`e2e/ext-e2e-firefox.spec.ts`), no job of its
  own: the image of CI holds the same Firefox.

Each test was run against a mutant of the driver:

| Mutant of the driver                       | Failed on                                     |
| ------------------------------------------ | --------------------------------------------- |
| a click from a script (`element.click()`)  | the click: the host is not granted            |
| the capture of another tab                 | the popup and the click: the capture is blank |
| the options page guessed as `options.html` | the options page                              |
| the popup that opens the options page      | the popup                                     |
| the hosts of the spec left out of the copy | the hosts of the copy                         |
| the prompts left on                        | the click: the prompt stays                   |

## The public demonstration (FRU-79)

### The rules, in short

- **The public demonstration is this playground, built in development mode** (FRU-79, FRU-777):
  `demo.fruitback.com`, with its worker on `api.demo.fruitback.com`. A production build of the page
  loses the component and the file of a note (measured: `bound qi`, and a chunk of the bundle), and
  those two are the product. `apps/playground/Dockerfile` therefore builds as the E2E suite does
  (`react-router build --mode development --minify false --sourcemapClient`) and serves the build
  with `react-router-serve`: no server of Vite since FRU-777. The address of the worker and the
  notice are build arguments, with the values of the demonstration as defaults. It must hold no
  secret and no volume. Anybody can write to that worker: it keeps its notes in SQLite,
  holds no key of any tracker, and is emptied every night by `apps/playground/demo/reset.sh`, from
  the crontab of the host. Dokploy builds both applications from `main` on each push.

### The reasons, and the history

A reviewer of a browser store installs the extension and tries it. With no worker to reach and no
page to try it on, the extension does nothing, and that is a refusal. The same instance shows the
product to somebody without `pnpm dev`.

- **`demo.fruitback.com` is the playground, `api.demo.fruitback.com` its worker**, on em-sakuga-01
  through Dokploy (project `fruitback`). Dokploy builds both from `main` by their Dockerfiles. The
  worker is not pulled from ghcr: that package is private, and it was two weeks old on that day.
- **The playground runs in development mode, and that was measured, not preferred.** On a
  production build, a note planted on the « Ajouter » button carries
  `{ component: 'bound qi', file: '/assets/site-state-Bgn4uEnK.js' }`. In development mode the same
  click carries `{ component: 'Button', file: 'site.tsx', line: 58 }`. The component and the file
  come from metadata that only a development build of React keeps.
- **Since FRU-777 that development build is served, not the server of Vite.** Measured on the image
  with a worker of its own: a note planted on « Ajouter » carries `{ component: 'Button', file:
  '../../../app/components/site.tsx', line: 58, column: 5 }`, through the client source maps. The
  page loads 22 resources where the server of Vite loaded 105, and its console says nothing of Vite.
  The step « Boot the demonstration » of `ci.yml` fails on an image that serves `/@vite/client`
  (measured on the image of before: it answers `200`, and the step stops there).
- **The container holds nothing.** No secret in its environment, no volume, and its files are this
  public repository. The source maps of the client are public for the same reason. Do not copy this
  Dockerfile for a real site: a real site serves a production build.
- **The worker holds no key.** SQLite, `FRUITBACK_READ=public`, `RATE_LIMIT_PER_MINUTE=10`,
  `ALLOWED_ORIGINS=https://demo.fruitback.com`, and no session path: a session needs an identity
  secret, and this instance must hold none. `TRUSTED_PROXY_HOPS=1`, because Traefik is in front:
  with 0, every visitor is Traefik, and they all share one limit of 10.
- **The store has no named volume, so a new deployment starts empty.** The image declares `/data`
  as a volume, and Swarm gives each new container its own. That is accepted for a sandbox. Do not
  copy it for a real worker.
- **It is emptied every night at 04:00, Paris time in summer** (`0 2 * * *` UTC, in the crontab of `mheos` on the
  host: Dokploy's MCP has no scheduled task). `apps/playground/demo/reset.sh` is the script. It
  deletes the rows with `sqlite3` in the running container, with `PRAGMA foreign_keys = ON` so the
  replies go with their notes (measured: 1 note and 1 reply before, 0 and 0 after). Removing the
  file does nothing: the worker keeps its connection. A container that took no note has no table
  yet, and the script says so and stops.
- **The name of the Swarm service is in the script.** Dokploy generates it. If the worker
  application is created again, the name changes and the script finds no container: it then exits
  1 and writes that in `reset.log`.
- **The toolbar says what the page is** when `VITE_FRUITBACK_DEMO_NOTICE` is set. The dev loop and
  the E2E suite do not set it.
- **What it does not show: team mode.** That mode needs sessions, and sessions need a secret.

### On PostgreSQL: what is prepared, and what is not decided (FRU-223)

PostgreSQL becomes required (FRU-184), and the demonstration has no database and no secret, by the
choice written above. **What it becomes is a decision of Mathieu that is not taken**: a database
beside it that is emptied every night, the image of before kept as it is, or no demonstration.
Nothing here changes the demonstration of today, and nothing was deployed.

- **The worker of development is not an answer for it.** The demonstration runs the image, which
  refuses `FRUITBACK_DEV_DATABASE` and holds no PGlite.
- **`apps/playground/demo/postgres/` is what the first option needs from this repository.**
  `seed.sql` makes the workspace and the site `playground` that the page names: the console makes a
  site for a person who signed in, and nobody signs in there. It can run again.
  `reset.sh` takes the place of `../reset.sh`: it empties the notes, their replies and their
  pictures in the container of the database, gives the numbers back to 1, and runs `seed.sql`. The
  worker is not restarted. test:`gets its workspace and its site from seed.sql, twice with one
  result, and the worker serves the site` and test:`empties tables that the schema has, and no other,
  in reset.sh` hold the two files to the schema. `reset.sh` itself ran once by hand, on PostgreSQL 17
  in a container: see the pull request.
- **What that option costs, and why it is a decision.** A worker with a database refuses to start
  without `FRUITBACK_IDENTITY_SECRET` and `FRUITBACK_CONSOLE_URL`: the instance would hold a secret
  and the password of a database, where it holds nothing today, and the two sentences above (« the
  container holds nothing », « this instance must hold none ») stop being true for the worker. It
  also needs a PostgreSQL service in Dokploy, a volume or the acceptance of an empty database at
  each deployment, and the crontab of the host changed to the new script.
