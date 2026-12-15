# The published image

`ghcr.io/<owner>/fruitback-worker`: why the build stage is pinned to `$BUILDPLATFORM`, why every
architecture is checked before anything is pushed, and why no tag — `sha-<commit>` included — is
immutable.

## The published image

### The rules, in short

- **`ghcr.io/<owner>/fruitback-worker`** (FRU-47), for `linux/amd64` and `linux/arm64`. A Raspberry
  Pi and an ARM VPS are ordinary self-hosting.
- **`ghcr.io/<owner>/fruitback-console` is a second image** (FRU-222), and not the console inside
  the image of the worker: the worker holds the keys of the trackers, and a web application served
  from it is one more surface beside them. `release-image.yml` publishes it with its own two jobs,
  `check-console` and `publish-console`, behind the same gates and with the same tags; the two
  images do not wait for each other.
- **The image of the console holds the address of no worker.** `FRUITBACK_API` is read when the
  container starts: `entrypoint.sh` writes it in `/tmp/fruitback/config.js`, which the page loads
  before its bundle (`app/instance.ts`), and its origin in the `connect-src` of the policy. **The
  value is held to the letters of an address before either file is written**: it goes into a header
  and into a script, and a quote, a space or a semicolon would add a source or a statement. No
  address, or what is not one, stops the container with a sentence. The job `docker image` starts
  it for two workers, and with seven values that are not addresses.
- **The build argument `VITE_FRUITBACK_API` is still taken**, for the Cloud: Dokploy builds the
  console from the repository with it and gives the container no variable. It is then the address
  of a container that is given none. The job builds that image too and starts it with no variable.
- **The console runs as user `101`, and writes under `/tmp` only.** Its own `nginx.conf` has no
  `user` line, a pid and temporary paths under `/tmp`, and the entry scripts of the base image are
  removed: they write under `/etc`. It listens on `80` by default, which Docker lets any user open;
  `FRUITBACK_CONSOLE_LISTEN` is for a runtime that does not, and the compose file sets `8080`.
- **The job `docker image` builds its four images with one `docker buildx bake`** (FRU-344):
  `docker-bake.hcl` lists the worker, the demonstration, the console and the console of the Cloud,
  and bake builds them side by side. Their cache is in the registry,
  `ghcr.io/<owner>/fruitback-buildcache`, not in the cache of GitHub Actions: their layers held 9.5
  GB of its 10.6 in October 2026, and it evicted the store of pnpm. Every run of ci.yml reads that
  cache and none writes it: the job `layer-cache` of `release-image.yml` writes it, once `ci` passed
  on `main`, so no pull request writes layers that a later build reads. The job runs
  on a pull request only when it changes a file of those images or of their checks
  (`tools/ci/changes.ts`, held to the `COPY` lines of each Dockerfile by `ci-images.test.ts`).
  The builds of `release-image.yml` itself still cache in GitHub Actions.
- **The build stage is pinned to `--platform=$BUILDPLATFORM`.** It produces one bundled JavaScript
  file whose bytes are identical on every platform, so emulating the install and the bundle buys
  nothing. Only the runtime stage is emulated.
- **`latest` moves on a published release `v*` and never on a merge to `main`**; `main` publishes `edge`, and
  `sha-<commit>` is written with it. **No tag is immutable**, `sha-<commit>` included — a tag names a
  commit, only a digest names a build.
- **The runtime stage holds no npm** (FRU-79). The base image carries npm, npx and corepack, the
  worker runs none of them, and the release gate scans npm's own dependencies: every build of `main`
  was refused for two weeks on a package inside npm, so `edge` stayed two weeks old. `apk upgrade`
  does not reach those files. **A release that fails publishes nothing and says so only in the
  Actions tab**: look at `release-image.yml` after a merge, not only at `ci.yml`.
- **Nothing is published from a commit that did not pass `ci.yml`** (FRU-172). The `publish` job of
  `release-image.yml`, of `release-extension.yml` and of `release-npm.yml`, needs a job `ci` that
  calls `ci.yml` on the same commit. `workflows.test.ts` fails on a job that holds a write permission and does not name
  that job in its own `needs`, or that holds `always()` in its `if`. A push to `main` therefore runs
  the checks twice: in `CI`, and in `Release image`.
- **Trivy runs with `ignore-unfixed`**, and its version carries the `v` (`# v0.36.0`). One tag out
  of seventy-five is unprefixed, so the wrong form looks valid until the next bump.
- **The checks of `release-image.yml` build the runtime stage with no cache** (`no-cache-filters:
  runtime`). From the cache of GitHub Actions, its `apk upgrade` kept the packages of the day the layer
  was made: the console was refused from 2026-11-08 on `musl` 1.2.5-r23, while Alpine already shipped
  r24. The publish job reads the layers that the checks wrote, so it pushes the image they scanned.
- **Every `uses:` is pinned to a 40-character commit SHA, with its version as a trailing comment**
  (FRU-69). A tag can move to other code, and the `publish` job of `release-image.yml` holds
  `packages: write`.
  `.github/dependabot.yml` moves an existing pin, SHA and comment together. It does not pin a new step:
  `workflows.test.ts` fails on any `uses:` that is not a SHA followed by its version.
- **No step negates a command with `!`** (FRU-222). GitHub runs a step with `bash -e`, and bash does
  not stop on a command that `!` inverts: `! grep -q unsafe-inline` left the step green with
  `unsafe-inline` in the policy of the console. A check of an absence is written
  `if grep …; then exit 1; fi`, and `workflows.test.ts` fails on the other form.
- **No step pipes into a quiet grep** (FRU-713). `grep -q` exits at its first match, the command that
  writes to it can then get SIGPIPE, and `set -o pipefail` fails the line although the match was
  found: `curl … | tr -d '\r' | grep -qi '^cache-control: no-store$'` failed once with « tr: write
  error: Broken pipe ». The `tr` of `ubuntu-26.04` (uutils) writes each read at once, where GNU `tr`
  wrote its output in one go, so the window opened with that image. Keep the output in a variable,
  then test it: `headers=$(curl … | tr -d '\r')`, then `grep -qi '…' <<<"$headers"`.
  `workflows.test.ts` fails on the piped form.
- **`persist-credentials: false` on every checkout** — `actions/checkout` otherwise writes the token
  into `.git/config`, where any later step reads it.
- **Only the `publish` job holds the write permissions** (FRU-70). The workflow grants
  `contents: read`, and `packages`, `id-token` and `attestations` are declared on `publish` alone, so
  `check` builds, emulates and scans with a token that cannot publish. `ci.yml`'s `zizmor` job audits
  the workflows offline on every pull request and fails on any finding: a permission widened back or
  an unpinned action is a red check, not a review comment.

### The reasons, and the history

- **`ghcr.io/<owner>/fruitback-worker`, and self-hosting stops needing this repository** (FRU-47).
  Building from source on a small VPS means a clone, a pnpm install and a full compilation, which
  fails for lack of memory about as often as it succeeds.
- **The build stage is pinned to `--platform=$BUILDPLATFORM`, and that is what makes arm64 cheap.**
  What the stage produces is one bundled JavaScript file, and those bytes are identical on every
  platform, so emulating `pnpm install` and esbuild buys nothing. Measured cold on the arm64 → amd64
  leg: **27 s with the pin, 1 min 32 s without**. Only the runtime stage is emulated, and all it does
  there is `apk add sqlite`.
- **`linux/arm64` is not a nicety.** A Raspberry Pi and an ARM VPS are ordinary self-hosting, and an
  amd64-only image excludes them with an error that reads like a broken download.
- **`latest` moves on a published release `v*` and never on a merge to `main`**; `main` publishes `edge`. A
  `latest` that followed every merge takes away the one thing a tag is for. `sha-<commit>` is
  written with `edge`, which is what a bisect or an incident needs. Two kinds of commit have none:
  see below.
- **No tag is immutable, `sha-<commit>` included.** Rebuilding the same commit republishes it under a
  new digest, because `org.opencontainers.image.created` moves. A tag names a commit; only a digest
  names a build, and the README says so rather than promising an immutability the registry does not
  give. Raised in review, against a table that claimed `sha-<commit>` never moves.
- **Publishing is a second workflow, not a job in `ci.yml`.** That file's `image` job builds one
  architecture and `load: true`s it to boot it, and **a multi-platform build cannot be loaded into
  the daemon at all**. The two cannot be merged.
- **Apart, and not independent** (FRU-172). On 2026-10-11 `release-image.yml` published `46a5fa7`
  while `typecheck` and `test` failed on it, and `f812d97` while its run of `CI` was cancelled. The
  two workflows started on the same push, and this one waited for nothing. Measured on those runs:
  the image was pushed about 2 minutes after the merge, and `CI` needs about 4 minutes 30 to finish,
  so the image was out before any check could fail. `publish` now needs `ci`, a job that calls
  `ci.yml`. The other way was a step that asks the API for the run of `CI` on the same commit: that
  takes `actions: read`, a wait in a loop, and an answer for a run that does not exist yet. A `needs`
  is enforced by GitHub. Its price is a second run of the checks on each push to `main`.
- **Not every commit of `main` has its `sha-<commit>`.** A commit that fails a check is not
  published. And the group of this workflow is its ref, with `cancel-in-progress: false`: a run
  waits for the one before it, and a third run cancels the one that waits. Measured on 2026-10-11
  with three pushes 9 seconds apart to a branch made for it: the first run went on, the second was
  cancelled, the third waited. So the middle one of three merges in a row is not published. The
  last one is, and `edge` names it. A group for each commit would let an older run finish last and
  move `edge` back.
- **The call is written `$/.github/workflows/ci.yml`.** That form reads the file from this
  repository at the commit that runs. `zizmor` 1.30.1 reports the `./` form as a finding
  (`self-repository`), and its job fails on any finding.
- **`release-image.yml` checks every architecture it publishes, one job each, before anything is
  pushed.** The first version checked only the runner's own — so an arm64 failure in the base image,
  the `apk add` or the healthcheck passed every gate and shipped, **on the architecture the workflow
  exists to serve**. Raised in review. A single-platform build _can_ be loaded into the daemon, which
  is what lets the arm64 image be started under binfmt rather than only built; only a multi-platform
  build cannot. The publish job then reads both caches and assembles.
- **The check asserts the image _refuses_ `FRUITBACK_STORE=memory`.** `NODE_ENV=production` is what
  refuses it, and a `--target` that stopped at the build stage would drop that with no other symptom.
  Mutation-tested: an image built without the `ENV` line answers `store: memory` and the step fails.
  It matches the `503` and the **variable name**, never the prose beside it — the diagnostic has to
  name the variable and has its own tests, while the wording is free to change, and a check reading
  the wording would go green on a broken image.
- **The job `docker image` of `ci.yml` asserts that the image refuses `FRUITBACK_DEV_DATABASE`**
  (FRU-223), the same way: the `503` and the name of the variable. That switch gives `pnpm dev` and
  the E2E suite a PostgreSQL in the process (PGlite). The step also lists the files of the image and
  fails on a name that holds `pglite` or `dev-worker`: the refusal is a line of `env.ts`, and the
  absence of the files is what makes it true whatever that line says. PGlite is a development
  dependency, and the bundle starts at `main.ts`, which imports no `*.fixture.ts`
  (test:`is in no file that the bundle of the image starts from`).
- **`ci.yml`'s `image` job stays, and it is not the same job.** It is the only one that runs on a
  **pull request**, which is where a broken Dockerfile has to be caught; this workflow runs after the
  merge. They use different gha cache scopes, so neither evicts the other.
- **A misconfigured worker does not exit — it serves `/health` as `503`.** So the check waits for an
  answer and reads its status; a check that waited for the process to exit would hang until the job
  timed out. That was the first version, and it was measured hanging.
- **The runtime stage removes npm, npx and corepack (FRU-79).** The gate failed on
  `brace-expansion` (CVE-2026-102276, CVE-2026-102278) and `undici` (CVE-2026-19534), all three
  under `/usr/local/lib/node_modules/npm`. The worker never runs npm: its bundle holds its own
  dependencies. Every build of `main` from 2026-09-24 to 2026-10-08 was refused, so `edge` was two
  weeks behind `main` and nobody saw it: the failure is a red run of a workflow that no pull request
  shows. After the removal the same scan finds nothing (measured with Trivy 0.70.0 on the local
  build), and `server.mjs pair` and `forget` still run in the image.
- **The bundle has a `createRequire` banner since FRU-141**, in the `build` script of the worker. `pg`
  is CommonJS, and esbuild leaves its `require('events')` as a dynamic require that an ESM file does
  not have. `/health` opens no database, so a bundle without the banner is green there and answers
  `502` to every read (measured). The `docker image` job therefore boots the image a second time,
  beside a PostgreSQL container, and probes a read: `{"error":"unknown-client"}` says that the
  bundle reached the database and applied its migration.
- **better-auth is in the bundle since FRU-144, and the bundle is 3,711,008 bytes**, from 959,289.
  Its code is behind a dynamic import: a worker without `FRUITBACK_AUTH_SECRET` runs none of it, and
  a test reads that on the graph of the bundle. It serves no route, so nothing reads it on `/health`
  or on any request. The `docker image` job therefore boots the image a third and a fourth time on
  one database, without the secret and with it: the one with the secret must write « better-auth is
  ready, under /console/auth » in its log, the other must write nothing of better-auth, and both
  must answer `404` under `/console/auth/`. The numbers are in [worker.md](worker.md).
- **The image holds one folder beside the bundle since FRU-180: `drizzle/`**, the migrations of the
  PostgreSQL database. They are files that `drizzle-kit` wrote, and the worker reads them when it
  first calls its database. A worker without `FRUITBACK_DATABASE_URL` never opens the folder. An
  image without it answers `502` to the same read, and the job counts the rows of
  `__drizzle_migrations` against the journal of the repository, on both databases it boots. Drizzle
  brings the bundle to 4,041,092 bytes; the numbers are in [worker.md](worker.md).
- **The scan of the image does not see what is inside the bundle, so CI asks the lockfile**
  (FRU-143). Trivy reads the packages of the image, and `server.mjs` is one file: it never saw `zod`,
  and it does not see `pg` and its six packages, or better-auth and the sixteen packages it brings.
  The `dependencies` job runs `pnpm audit --prod`, which needs the lockfile and installs nothing.
  Measured on a copy of the manifests and the lockfile: with `minimist` 1.2.5 added to the
  dependencies of the worker, it reports one critical advisory on `apps__worker>minimist` and exits 1;
  on the lockfile as it is, it exits 0. `pg` and `better-auth` are also each pinned to one exact
  version in the catalog, and a test refuses a range.
- **`--prod` does not see a devDependency, and one gap stays open.** Measured: the same `minimist`
  as a devDependency of the worker passes `pnpm audit --prod`, and fails `pnpm audit`. The widget
  compiles `react-grab` and `zod` into what it publishes, and they are its devDependencies
  (`packaging.md`): this job does not see them. `pnpm audit` with no flag would, and would also fail
  on an advisory of a tool that ships nowhere. Not decided here.
- **The job fails when the registry does not answer.** `--ignore-registry-errors` would make it
  green that day, and a check that is skipped proves nothing. Run it again.
- **Trivy runs with `ignore-unfixed`.** An Alpine CVE with no patch available reddens every release
  for something nobody can act on, and a gate that cannot be satisfied is a gate somebody deletes.
- **Every action is pinned to a commit SHA, with its version as a comment (FRU-69).** A tag can be
  moved to other code, and the `publish` job holds `packages: write`, so a moved tag could publish the
  image. Each SHA is the commit the tag named when it was pinned, so the pin changed no behaviour.
  `.github/dependabot.yml` moves the SHA and the comment together; without it the pins would freeze.
  Dependabot does not pin a new step that names a tag, so `workflows.test.ts` fails on one.
- **`org.opencontainers.image.source` is the one label with an effect** rather than a description:
  GHCR reads it to attach the package to the repository, which is what gives the package its page,
  its README and its licence. The volatile labels come from `docker/metadata-action`, which is the
  only place that knows them.
- **Attaching the package is not publishing it, and conflating the two is a documented install that
  does not work.** A new package inherits the repository's visibility, so on a private repository it
  is private and an unauthenticated `docker pull` answers `denied` — no label changes that. Making it
  public is a manual, one-time change in the package settings, and the README says so above the
  `docker run` rather than leaving a stranger to discover it. Raised in review, twice.
- **`persist-credentials: false` on both checkouts.** `actions/checkout` writes `GITHUB_TOKEN` into
  `.git/config` by default, where any later step can read it — and the `publish` job's token carries
  `packages: write`. Nothing runs a git command after the checkout, and `docker/login-action` is
  handed the token explicitly.
- The push needs `packages: write`, the attestations need `id-token: write` **and**
  `attestations: write`. A missing one fails at the end of a long build with a 403 that names nothing.
- **Only `publish` holds those three (FRU-70).** They were granted at workflow level, so `check` held
  them too while it built, emulated and scanned. The workflow now grants `contents: read`, and
  `publish` declares the rest. `ci.yml`'s `zizmor` job audits the workflows offline on every pull
  request, so a permission widened back fails a check.
- **The publish leg cannot be proven from a branch.** What was proven locally: both architectures
  build, the manifest list carries both plus a provenance and SBOM attestation each, the image runs
  as `node` with `NODE_ENV=production`, and the smoke script passes against the real image and fails
  against the mutant. Verified by pushing to a throwaway `registry:2` on localhost.

## The compose file (FRU-48)

### The rules, in short

- **`docker-compose.yml` pulls the image, and `compose.test.ts` holds it to the worker** (FRU-48).
  The `worker` service passes exactly `WorkerEnv` plus every store's `envNames`, except `NODE_ENV`,
  `HOST` and `FRUITBACK_FAKE_LINEAR`. Each value comes from `.env`, except `PORT`, which is the literal
  `8080`; the host side reads `FRUITBACK_PORT`. `.env.example` assigns exactly what the file
  interpolates. A new variable in the worker fails the suite until both files carry it.
- **CI's `image` job goes from an empty directory to a pin a visitor planted** (FRU-48, FRU-225),
  with the fresh builds tagged under the names the file pulls. It fills the five lines `.env.example`
  asks for, with the commands it gives, then `docker compose up --wait`, the sign-in link of the first
  administrator from the log, a workspace and a site through the API of the console, and a note of a
  visitor with no account (`plant-a-pin.ts`). A variable exported in the shell wins over `.env`, so
  run the same check locally under `env -i`.
- **The three services start together** (FRU-225): every worker needs its database, and the console
  is how an administrator makes a site. No profile is left. `FRUITBACK_POSTGRES_PASSWORD` is required
  by the file (`:?`), and the address the worker gets is made from it, unless `.env` names another
  database. `compose.test.ts` holds, each seen failing on a planted change: no profile, the wait of
  the worker, no published port, no password in the file, a volume of its own, and the image that CI
  and `restore-drill.sh` run, by its digest.
- **`worker` stays the first service of the file.** `compose.test.ts` reads the first `environment:`
  block as the worker's. The variables of another service are not the worker's:
  `FRUITBACK_POSTGRES_PASSWORD` is in `.env.example` and in the guide, and the worker does not read it.
- **The worker waits for its database to be healthy** (`depends_on`, FRU-225), and for nothing else.
  It still opens the database at the first request that needs it, and a failure is not kept: the next
  request tries again. Before FRU-225 it waited for nothing, because the database was optional.
- **The image with no database refuses to serve** (FRU-225): `/health` answers `503` and names the
  variable and the page, every other route `500`, and Docker marks the container unhealthy. The CI job
  measures it, and each variable of a worker of before, one at a time, refused by its sentence.
- **A backup of PostgreSQL is checked by reading it to its end, never with `pg_restore --list`.**
  Measured on a dump of 806,907 bytes: `--list` accepts it cut to 90 %, to 50 % and to 10 %, because
  it reads the table of contents at the start of the file. `pg_restore -f /dev/null` refuses each
  one. `snapshot-pg.sh` and the guide use the second.
- **`restore-drill.sh` is the restore, run whole, in CI's `image` job.** It fills every table,
  takes a snapshot with `snapshot-pg.sh`, restores it on another server with the commands of the
  runbook, and compares each table: its number of rows and a digest of its rows. Seen failing on
  four planted changes: a row lost, a row changed with the count the same, a table with no row in
  `drill-seed.sql`, and `--list` in place of the whole read. A migration that adds a table adds its
  rows to `drill-seed.sql`: the drill refuses a table with no row.
- **The dump of the drill loses its last 100 bytes, and not its half.** A small dump cut to half
  loses a part of its table of contents, and `--list` then refuses it too: the drill passed with the
  weak check until the cut was moved to the end (measured).

### The reasons, and the history

- **It pulls the image, and it is the one file a stranger downloads.** It used to build from the
  repository, and called itself a reference to keep in step by hand with a Dokploy deployment that
  never reads it.
- **`FRUITBACK_IMAGE` is a complete reference, not a tag.** A variable placed after the colon can only
  be a tag, so the digest pin the docs recommend could not be written. Raised in review. Compose does
  not pull a tag it already has, so an update is `docker compose pull` first; `pull_policy: always`
  would make the CI run, which uses a local tag, try the registry.
- **Drift is a test.** `compose.test.ts` reads `WorkerEnv` out of `env.ts` and every `envNames`
  literal out of the connectors. The `worker` service must pass exactly those variables, each from
  `.env`, except three it names with a reason: `NODE_ENV`, `HOST` and `FRUITBACK_FAKE_LINEAR`. `PORT`
  is pinned to `8080`, and the host side reads `FRUITBACK_PORT`. `.env.example` must assign each
  interpolated variable exactly once. Eighteen mutations, the three detectors included, turn it red.
- **The store is a variable, not a compose profile.** The ticket asked for one profile per connector.
  Profiles need one service per connector, and four documented commands say
  `docker compose exec worker`: the SQLite backup in `.env.example` and `self-hosting.md`, and the
  pairing command in `.env.example` and `reviewing.md`. SQLite was the default until FRU-225, and
  `postgres` is since. Linear is
  `FRUITBACK_STORE=linear` and two keys. GitHub is `FRUITBACK_STORE=github` and three variables
  (FRU-32).
- **`TRUSTED_PROXY_HOPS` is 0 in this file and 1 in the code.** The file publishes the port with
  nothing in front. The old file said 1 with a published port, which is the forgeable case: each
  forged `X-Forwarded-For` gets a new bucket. Measured, forged reads kept answering `200` past the
  limit with 1, and answered `429` with 0.
- **CI plants a pin through the file.** The `image` job copies only the compose file and
  `.env.example` into an empty directory, and tags the image it built under the name the file pulls.
  Then `plant-a-pin.ts` plants and reads back, the containers are recreated, and the pin is read
  again. The recreate proves that the notes are in the database, and not in a container. Since
  FRU-225 the pin is planted on a site the first administrator made, as a visitor with no account.
- **The volume is scoped to the Compose project, and that was decided twice.** A review asked for
  `name: fruitback-data`, so that the compose file and the `docker run` example open the same volume.
  The next review showed the cost: a global name shares the data of every stack on the host, and
  `docker compose down -v` in one stack deletes the other's. Losing data is worse than a documented
  difference, so the name went back to Compose's default and `compose.test.ts` refuses a `name:`.
- **An `.env` from before this file is read differently.** It has no `FRUITBACK_STORE`, says `PORT`
  for the host port and `TRUSTED_PROXY_HOPS=1`. `self-hosting.md` lists the four changes, and
  `.env.example` repeats each one beside its variable.
- **An old SQLite deployment keeps its data in an anonymous volume.** The image declared
  `VOLUME /data` until FRU-226, and the old file mounted nothing there. The new named volume starts empty, so the
  upgrade section copies each database out with `.backup` and back in with `.restore`: the notes,
  and the sessions when `FRUITBACK_SESSION_PATH` was set. Tested on a stand-in for the old file with
  sessions on: the pin and the pairing code were both back after the restore.
- **The `docker run` example sets `TRUSTED_PROXY_HOPS=0`.** It publishes the port directly, like the
  compose file, and without the variable the worker falls back to 1. The workflows' own `docker run`
  lines are readiness probes on a runner, not commands anybody copies, and were left alone.
- **A shell variable wins over `.env`.** A `LINEAR_API_KEY` exported in a shell profile reached
  `docker compose config` with `.env` empty. The local run of the same check used `env -i`.

## The self-hosting guide (FRU-50)

### The rules, in short

- **`docs/self-hosting/environment-variables.md` is held to the same list** (FRU-50; its own page
  since FRU-427, the section _Every environment variable_ of `self-hosting.md` before). It must name
  exactly the worker's variables and the compose file's, one table row each, with the code's defaults
  for `PORT`, `TRUSTED_PROXY_HOPS` and `RATE_LIMIT_PER_MINUTE`. What a wrong value breaks is written
  from measurements on the image; re-measure a row before changing it.
- **A documented `sqlite3 .restore` must check its file first** (FRU-50). A missing file restores as an
  empty database and exits `0`, which erased every pin in a measurement. Chain the steps with `&&`,
  put `test -s` before `.restore`, and stop the worker while it runs.
- **`/health` checks the configuration and never the store** (measured, FRU-50): a SQLite directory
  that does not exist, or a refused Linear key, answers `200` there and `502` on the first read. Do
  not describe `/health` as proof the worker can serve.
- **The compose file sets `TRUSTED_PROXY_HOPS` to 0; the code defaults to 1.** The file publishes the
  port directly, and 1 there lets a forged `X-Forwarded-For` escape the rate limit (measured). Keep
  the two defaults apart in prose: `security.test.ts` pins the code's.

### The reasons, and the history

The ticket turned moved material into a guide that someone who did not write the code can follow.
What it took was mostly measuring, because four things the documentation said were not true.

- **"Each proxy appends to `X-Forwarded-For`" was wrong, in five places.** Measured with the worker
  behind each proxy on a Docker network: Traefik v3.5 and Caddy 2.10 replace the header with the
  address they saw, so a forged `1.2.3.4` never reached the worker. nginx 1.29 with
  `$proxy_add_x_forwarded_for` keeps it and appends. nginx in front of a default Traefik loses the
  client's address, because Traefik overwrites nginx's header with nginx's address; with
  `forwardedHeaders.trustedIPs` set to nginx, Traefik appends and a count of 2 is right. nginx with
  `X-Forwarded-For $remote_addr` replaces, and a count of 2 there answered 20 × `200` then 4 × `429`,
  so the guide's snippet uses it. The first run of that measurement answered nothing: nginx resolves
  `proxy_pass` once at start, and it started before its upstream existed. The sentence
  is gone from `CLAUDE.md`, `SECURITY.md`, `install.md`, `decisions/worker.md` and the old guide. The
  claim that the leftmost entry is correct behind Cloudflare went too: nobody measured it.
- **A wrong count costs different things behind different proxies.** Too high behind nginx, 24
  forged reads all answered `200`. Too high behind Traefik or Caddy, the chain is shorter than the
  count, the worker falls back to the connection's address, and every caller shares the proxy's
  bucket. One caller cannot tell a right count from a shared bucket: both give 20 × `200` then
  4 × `429`. That is why the guide's check has a second step, a read from another network.
- **`/health` checks the configuration, not the store.** A SQLite file in a directory that does not
  exist, and a Linear key that Linear refuses, both answered `200` on `/health` and
  `502 store-unavailable` on the first read. Documented, not changed: a probe that calls the store
  takes the container out of routing during a store outage, when the widget needs the `502` to keep
  the note. It is the same reason `/health` never touches the `Kv`.
- **`install.md` showed `{"ok":true}`.** The answer carries `store`, and `openRead` when a client's
  pins are public.
- **Wrong values the worker accepts**, which the guide documents rather than this ticket changing
  them: `FRUITBACK_HIDE_COMMENTS=true` hides nothing, because only `1` does; `HOST=127.0.0.1` or a
  `PORT` other than the published one leave the container `healthy` and unreachable, because the
  healthcheck probes from inside. `PORT=abc` is the opposite case: `readPort` falls back to 8080, but
  the healthcheck interpolates the raw value, so the container is `unhealthy` while it serves. The
  first version of the guide said it fell back in silence; a review found the healthcheck, and a
  measurement confirmed it.
- **An origin with a trailing slash is accepted at boot and refuses every browser call.**
  `ALLOWED_ORIGINS=https://staging.example.com/` answered `403 origin-not-allowed` to the origin the
  browser sends.
- **The sizing numbers carry their conditions.** One CPU, Apple Silicon under OrbStack, SQLite, and
  the rate limit raised so the load tool was not refused. Reads are served from the 15-second cache,
  so they measure the cache and the JSON. Memory stayed under 200 MiB with a 2 020-pin page.
- **The variable reference is a test.** `compose.test.ts` compares the rows of _Every environment
  variable_ with `WorkerEnv`, every store's `envNames` and the compose file's interpolations, and
  checks three defaults against the constants. Four mutations turn it red: a row removed, a row added,
  and a wrong default for the rate limit and for the hop count.
- **The guide was walked literally, by its author.** From an empty directory, under `env -i`, with the
  image served by a local registry: compose up, the curl pin, backup, restore, the proxy check,
  `FRUITBACK_PORT=127.0.0.1:…`, the boot log, `SIGTERM`, and the `docker run` command. The first
  rollback test passed for the wrong reason. `{{index .RepoDigests 0}}` returned
  `fruitback-worker@sha256:…`, a local name, and the rollback found the image still on the machine.
  The guide now greps the registry's line, and the rollback was run again with every local copy of the
  old image deleted: Compose pulled the noted digest, and the pin was still there. What was not done
  is the ticket's own test, a stranger on a clean machine: the package is still private.
- **`.restore` from a missing file erases the database, and reports success.** Found while answering
  a review that asked to stop the worker during a restore. `sqlite3 /data/fruitback.db ".restore
  /data/missing.db"` restored an empty database and exited `0`, and the worker came back `healthy`
  with no pins. The guide's restore ran its copy step and its `.restore` as separate lines, so a
  failed copy was one line away from that. Every documented restore now chains its steps with `&&`
  and checks the file with `test -s` first, and the worker is stopped while it runs. Measured on both
  paths, with Compose and with `docker run`: a good backup gives back its pins, and a missing one
  stops the commands with every pin still there.
- **The migration from before FRU-48 needed the same contract, and a review found two more gaps.**
  Its `break` left the loop and fell through to the `docker compose up` after it, so a failed restore
  still started the worker on the empty volume. And `for db in $dbs` iterates once under zsh, which
  does not split a variable into words. The block now uses `docker compose create`, lists the files in
  the loop, restores in one-off containers, and starts the worker only when a flag says every restore
  succeeded. Measured in bash and zsh: with both files the pin and the pairing code came back; with
  one missing, the worker was created and never started.

## The guides on fruitback.com (FRU-322)

### The rules, in short

- **A step a reader acts on has its picture**, in the light scheme. Since FRU-486 the pictures of
  `docs/reviewing.md` and `docs/install.md` are taken by `e2e/first-note.spec.ts`, never by hand:
  `pnpm guide:captures`, and [onboarding.md](onboarding.md) « The guide » says how. The spec moves
  the pointer off the page before a capture: a button under it is drawn in its hover colour.
- **The colours of code blocks and quotes are ours, not the theme's.** Since FRU-417 the guides use
  no theme: `docs/assets/docs.css` draws the code on `#1c1917` with its own Rouge palette, the
  `docs-code-*` tokens of `apps/site/src/theme.css` since FRU-681, and each colour holds 4.5:1 at
  least on it. `docs-site.test.ts` computes each ratio. Before FRU-417,
  `docs/assets/css/style.scss` overrode the palette of `jekyll-theme-primer`, on `#f6f8fa` and
  `#f4f4f4`; the measurements below are of that site.

### The measurements

axe 4 (`color-contrast`) on the published pages, 2026-10-20, light and dark (the theme has no dark
scheme, so both read the same):

| Pages                                                                                              |    Before | With the override |
| -------------------------------------------------------------------------------------------------- | --------: | ----------------: |
| index, reviewing, install, modes, self-hosting, privacy, rest-connector, translating, architecture | 166 nodes |                 0 |

The failures were the Rouge builtins (`#0086b3`, 3.89:1), comments (`#999988`, 2.71:1), numbers
(`#009999`, 3.27:1), diff headers (`#999999`, `#aaaaaa`), the code of a quote (`#6a737d` on
`#f4f4f4`, 4.37:1), and the address in the drawn browser bar of the landing (`#78716c` on `#ece7e1`,
3.9:1, now `#57534e`). « With the override » is the same run with the stylesheet injected into the
published pages: Jekyll did not run locally.

## Publish a version (FRU-556)

The skill `release` sends an agent here: this repository releases by tag and GitHub release, with
no `production` branch.

### The rules, in short

1. **Everything moves together.** `.changeset/config.json` holds the extension, the worker, the
   console, the playground and the six packages in one `fixed` group: one bump moves the eleven
   `package.json`, the root included by hand.
2. **The extension asks for no changeset, so its features are in no changelog until the release
   adds them.** List them with `git log <last tag>..origin/main --oneline -- apps/extension`. If
   any is a `feat` or a `style` a person sees, write `.changeset/<name>.md` with
   `'@fruitback/extension': minor` and one line for each. The bump of the group is then a minor
   one: a release of only patch changesets would hide them behind `x.y.z+1`.
3. **The version PR.** Work in a worktree from `origin/main`, never in the main checkout, which
   holds work that is not committed. Then:
   - `pnpm changeset version`, then the root `package.json` by hand;
   - `oxfmt` on the changelogs, and `git checkout -- pnpm-lock.yaml tools/mutation/pnpm-lock.yaml`;
   - `ci-changeset.test.ts` and `test-inputs.test.ts` (vitest, `apps/worker`).

   The commit and the PR are `chore: version X.Y.Z`. The body names the open PRs of the extension
   that stay out, and the result of the next rule.

4. **The permissions of the manifest.** Build the extension of `main`
   (`WXT_FRUITBACK_CLOUD=https://api.fruitback.com npx wxt build` in `apps/extension`). Compare
   `permissions`, `optional_host_permissions` and `externally_connectable` of
   `.output/chrome-mv3/manifest.json` with the last tag. A new permission needs a reason in the
   dashboard of each store before the submission: say so to the person who approves.
5. **After the merge, by a person.** The tag is annotated, on the merge commit of the version PR,
   then the release:
   `git tag -a vX.Y.Z <merge sha> -m vX.Y.Z && git push origin vX.Y.Z`, then
   `gh release create vX.Y.Z --verify-tag --generate-notes --title vX.Y.Z`. The **published
   release** starts `release-extension.yml`, `release-npm.yml` and `release-image.yml`: a tag alone
   starts none of them.
6. **Two approvals stay a person's**: the environments `stores` (Chrome Web Store and AMO) and
   `npm`. `release-image.yml` publishes with no approval. The variable `CHROME_PUBLISH_TYPE` of
   `stores` decides the Chrome Web Store:
   - `DEFAULT_PUBLISH`: the version goes out when the review of Google passes;
   - absent or `STAGED_PUBLISH`: the version waits for « Publish » in the dashboard.

### What was met

- **v0.4.0**: the Chrome Web Store refused the submission (`INVALID_ITEM_METADATA`, « Check the
  Developer Dashboard »), while AMO took it. The fix is in the dashboard, not in the repository.
- **v0.5.0**: the job `captures of the guide` failed on `macos-latest`, which marked the run
  `failure` while `submit to the stores` and `attach to the release` passed. Read the job, not
  the run. A release run uses the workflow and the code **of the tag**: running it again does
  not pick up a fix merged after the tag.
- **v0.6.0**: the Chrome Web Store refused the upload with `FAILED_PRECONDITION`, « You may not
  edit or publish an item that is in review »: v0.5.0 was still in review. AMO took v0.6.0 in
  the same job, so running the job again sends Firefox a version it already has, and fails.
  Before the tag, look in the dashboard that no version is in review. If one is, wait, or cancel
  its review. After a refusal, upload the Chrome archive of the release by hand in the dashboard.
- **v0.7.0 and v0.8.0**: `captures of the guide` failed again, at `first-note.spec.ts:83` (« You are
  signed in ») and at `extension.ts:112` (the welcome page in 10 s). The cause is the Mac of GitHub,
  busy for minutes after it boots, and not the build of the tag: the build of the tag passes on a
  calm Mac. [onboarding.md](onboarding.md) « The guide » has the measures and the fix (FRU-732).
