# The worker, and where a note is stored

The Node service, who may read a pin, and the store interface — what `NoteStore` is, who validates a
connector's environment, and what a second connector with no markdown body actually proved.

## The worker

### The rules, in short

- It exists because a store's API key cannot ship in client-side JS — and, since FRU-31, because
  somebody has to hold the SQLite file too. **Resist putting logic here that belongs in the widget or
  in the store.** The rule is the point; "exactly one reason" was the wording until FRU-26, and it
  stopped being true when a store with no API key shipped.
- **Both paths canonicalize the page URL** — `POST /feedback` re-does `note.page.url` server-side and
  `GET /feedback` its `url` parameter. A client that skipped normalization would plant a pin nobody
  can find again.
- **The rate limiter and the read cache keep their state in a `Kv`** (FRU-49). **A worker with a
  database keeps it there** (`kv-postgres.ts`, FRU-67), so its replicas share one ceiling; a worker
  without one holds it in memory, and two replicas are then two ceilings. `kvFor` chooses, and no
  variable does. `kv.ts` is the seam and the memory store. **Values are strings**, so a value a
  remote store cannot hold fails here too.
- **A statement of `kv-postgres.ts` never names its table as a string, and the store never opens a
  transaction.** The schema of the tables is to be a setting (FRU-219), and a write of the `Kv`
  commits without waiting for the disk: inside a transaction, the whole transaction would.
- The read cache is two layers. **The in-flight promise stays in this process**, so a burst on one
  replica costs one call and N replicas cost at most N. The settled answer goes in the `Kv` for
  `CACHE_TTL_MS`. A failure is never written: an outage must not be served for the whole TTL.
- **A write invalidates by writing a new page version, never by scanning keys** — a `Kv` cannot be
  asked which keys match. The version is part of the cache key, so a read that was in flight while
  the pin was planted stores its stale answer under a version nobody will read.
- **The limiter refuses when the `Kv` does not answer** (`503 limiter-unavailable`): a limiter that
  opens during an outage is one anybody can open. `/health` never touches the `Kv`, because a
  readiness probe that depends on the `Kv` takes every replica out at once. A failed invalidation after
  a write is the opposite call — the issue exists, and a `502` would have the widget plant it twice.
- **`app.ts` keeps the request and every check of its caller, and each group of routes has its own
  module** (FRU-363). `app.ts` holds `handleRequest`, `routed` (the delivery loop, `/health`, CORS,
  the method, the limit, then the dispatch), the checks of the caller (`verifyForClient`, `routeFor`,
  `writesWith`, `memberOf`, `sessionWrites`, `writerIn`, `attributionFor`, `replyAuthorFor`,
  `endedSession`…). `GET` and `POST /feedback` are in `feedback-routes.ts` (FRU-374), the console in
  `console-routes.ts`, `/pair` and `/session/` in `session-routes.ts`, the replies and the verdicts
  under a note in `reply-routes.ts`, the files in `attachment-routes.ts`. **A module of routes gets
  the checks of the caller from `app.ts` in its seams (`CallerChecks`), never through an import of
  `app.ts`**: a test that plants a change in a copy of `app.ts` (`mutatedModule`) then reaches the
  routes of the module too. A test that plants a change in a module that `app.ts` imports gets the
  `handleRequest` of a copy of `app.ts` that imports the changed module. What a request reads is in
  `request-context.ts`, what the worker opens in `worker-stores.ts`, and the helpers of the notes,
  which check nobody, in `note-helpers.ts`.

### The reasons, and the history

- **`app.ts` is transport-agnostic** — a `handleRequest(request, env, context)` over web
  `Request`/`Response`. `server.ts` adapts `node:http` onto it and `main.ts` starts it. Keep new
  behaviour in `app.ts` and its modules of routes, so it stays testable without opening a socket.
- **`app.ts` was 108 KB, and no review read it** (FRU-363, after #427). Its routes moved, unchanged
  and with no test changed, into one module for each group: 58 KB. `GET` and `POST /feedback` stayed,
  because `visitor.test.ts` and `connect-routes.test.ts` planted changes in their bodies in `app.ts`.
  FRU-374 moved them too (36 KB): `mutatedModule` now loads `app.ts` through a changed module that it
  imports, and those three plants name `feedback-routes.ts`, with the same text and the same
  assertions. Measured: with the copy of `app.ts` importing the real module instead, exactly those
  three tests fail.
- The env is validated up front (`readConfig`), so a missing secret surfaces at boot and on
  `/health`, not as an opaque Linear error per request.
- `POST /feedback` re-canonicalizes `note.page.url` server-side. The read path finds notes by
  matching that URL inside the description, so a client that skipped normalization would plant a pin
  nobody can find again. `GET /feedback` canonicalizes its `url` parameter for the same reason.
- **The `description contains` filter is a substring match**, so `/pricing` also matches the notes of
  `/pricing?tab=annual`. `fetchNoteIssues` therefore re-checks `note.page.url` exactly before
  returning an issue — dropping that check silently mixes two pages' pins.
- The read cache (`cache.ts`) holds the in-flight promise **in this process** and the settled answer
  in the `Kv`, so a burst of visitors on one page costs one Linear call and N replicas cost at most N.
  Failures are never written: an outage must not be served for the whole TTL. See _The rate limit and the cache, behind a Kv_ below.
- Failure codes are deliberate: `400` the caller's fault, `403` origin not allowed, `413` oversized
  body, `429` rate-limited, `500` misconfigured, `502` `store-unavailable` (the widget should keep the
  note and retry), `401` the read needs an identity. `/health` answers `503` when misconfigured so a
  bad deploy is never routed to. **A code the widget reads is a promise**, so it names a role and
  never a vendor — `linear-unavailable` became `store-unavailable` with FRU-29 for that reason.

## PostgreSQL is required (FRU-225)

Decision of Mathieu, 2026-10-13: « il faut toujours un postgres quoiqu'il arrive pour faire tourner
fruitback même en self-hosted, sur une nouvelle db ou sur une db existante dans un schema dédié / et on
peut créer un compte quoiqu'il arrive aussi pour la partie admin ». FRU-184 is the epic.

### The rules, in short

- **`readConfig` refuses a worker with no database**, and says in one start all that it needs
  (FRU-217): `FRUITBACK_DATABASE_URL`, then `FRUITBACK_AUTH_SECRET`, `FRUITBACK_PUBLIC_URL`,
  `FRUITBACK_CONSOLE_URL` and `FRUITBACK_IDENTITY_SECRET`, which make an administrator able to sign
  in. `DATABASE_REQUIRED` and `REQUIRED_WITH_DATABASE` in `env.ts` are the sentences. Nothing is
  guessed: no SQLite to fall back on, and no secret made by the worker, which would change at each
  start or end in a backup.
- **The variables of a worker of before are refused by their sentence, never ignored**:
  `FRUITBACK_CLIENTS`, `FRUITBACK_SESSION_PATH`, `FRUITBACK_SQLITE_PATH`, `FRUITBACK_STORE=sqlite` and
  `FRUITBACK_FIRST_REVIEWER` (`REFUSED_SINCE_POSTGRES`). Each names what to do, and the ones that held
  data name `migrate-to-postgres` and « Upgrading » of `docs/self-hosting.md`. Empty is absent: the
  compose file hands each one over empty, so that a `.env` of before that still sets one is refused.
- **The default store is `postgres`**, and the compose file hands `FRUITBACK_STORE` over as `.env`
  says, even empty. `linear` and `github` stay, by name, as the store of the sites that have no
  tracker of their own. **A store left unnamed beside the variables of a tracker is refused**
  (raised by the heavy review of #336): before, that worker ran on Linear, and the new default would
  have moved its notes to the database with no word, its pins gone from the widget.
- **A refused worker still listens**: `/health` answers `503` with the list, every other route `500`,
  and the healthcheck of the image marks the container unhealthy (measured in the CI job `image`).
- **The code of before is still there, and no process reaches it.** `WITHOUT_DATABASE` in `env.ts`
  turns the refusals above off. It is a symbol, and `process.env` holds strings: only a test can set
  it, through `before-postgres.fixture.ts`. test:`keeps the worker of before out of any environment a
  process can be given` holds it, with the scan that finds no file of the bundle but `env.ts` naming
  it. The SQLite code went with FRU-226. The symbol stays for the client map of the tests: see
  _The SQLite stores go_.
- **`pnpm dev` and the E2E suite have their sign-in on**: `devEnvironment` gives the worker of
  development a secret of development and its own address (`http://localhost:<PORT>`).

### The reasons, and the measurements

- **It stops a production that is not switched over.** A worker with no `FRUITBACK_DATABASE_URL`
  answers `503` and nothing else, so this change enters a digest of production only after the switch
  of FRU-183 and the copy of `fb.db` (FRU-220). `apps/worker/cloud/README.md` says the order.
- **The test that held « a worker with no database loads nothing of Drizzle » went with that worker**
  (`loads no file of Drizzle and no file of the driver for a worker without the variable`, FRU-141,
  FRU-180). `postgres-stores.ts` still loads the stores at their first call, which keeps them out of
  `/health` and out of a refused worker.
- **Measured on the image built from this change**: with no database, `/health` answers `503` and
  names `FRUITBACK_DATABASE_URL`, `migrate-to-postgres` and the page; `/feedback`, `/session/sites`
  and `/console/me` answer `500`; Docker reports `unhealthy` after three probes. Each variable of
  before, alone beside a complete configuration, answers `503` with its own sentence. From a directory
  that holds only `docker-compose.yml` and a filled `.env.example`, `docker compose up -d --wait`
  brings the worker, its PostgreSQL and the console up healthy in 17 s; the sign-in link of the first
  administrator is in the log; the link, a workspace, a site and a visitor's note through the API of
  the console, then `--force-recreate`, and the note is still read.

## The SQLite stores go (FRU-226)

Child of FRU-184, stacked on FRU-225: it removes code that nothing reaches since a worker needs a
database.

### The rules, in short

- **No note, no session and no account is on SQLite any more.** `sqlite.ts`, `session-sqlite.ts`,
  `accounts-sqlite.fixture.ts` and their tests are gone, with the entry `sqlite` of `STORE_SPECS`.
  `FRUITBACK_STORE=sqlite`, `FRUITBACK_SQLITE_PATH`, `FRUITBACK_SESSION_PATH` and
  `FRUITBACK_FIRST_REVIEWER` stay refused by their sentence (`REFUSED_SINCE_POSTGRES`): an `.env` of
  before is still told what to do.
- **`WITHOUT_DATABASE` stays, for the client map of the tests.** The code of `FRUITBACK_CLIENTS` is
  still there, and nineteen test files hold it through `before-postgres.fixture.ts`. The variables
  of the files are refused to that worker too, because their code is gone.
- **A worker keeps sessions if and only if it has a database** (`hasSessions`). `sessionPath` is no
  field of the configuration. Three refusals that only a session file reached went with it: a file
  beside a database, a file beside a client map that declares no workspace, and a client whose key is
  the worker key.
- **`first-reviewer.ts` went.** FRU-225 refused the variable on every worker, so nothing read it.
- **`migrate-to-postgres` and `postgres-copy.ts` stay one more version.** `node:sqlite` is in Node,
  and the copy is the one way up. Its tests make their files with `postgres-copy.fixture.ts`: the
  last schema of each file (accounts 8, sessions 3, seeds 1) as literals, and plain statements. It
  holds no store.
- **The three conformance suites run on PGlite, always, and on PostgreSQL 17 in the job
  « postgres ».** Their controls change the source of `accounts-postgres.ts` and
  `session-postgres.ts`. Three controls break their rule another way than on SQLite: `addSite` is
  one insert with `onConflictDoUpdate`, so the control of « another workspace's site » is a store
  around the real one; the control of the cascade turns it off with
  `SET LOCAL session_replication_role = replica`; the control of a redeem that keeps its code spent
  runs it with `run` in place of `transaction`.
- **The image keeps `sqlite3` and the directory `/data`, and declares no volume.** « Upgrading » of
  `docs/self-hosting.md` restores the files of an old deployment with `.restore` in the new image,
  before the copy. `/data` stays owned by `node`,
  because an empty named volume takes that owner. `sqlite3` is 1.4 MB: 73,038,684 bytes with it,
  71,608,982 without (measured on the image of `main`).
- **`cloud/snapshot.sh` and the SQLite restore of the runbook are gone** (FRU-393, 2026-10-25), with
  the SQLite files of the volume of the Cloud. A copy of the files stays on the host, apart.

### The reasons, and what was measured

- **Each case that went held SQLite alone**, or the file of the sessions, and the pull request names
  each one with its reason. The others run on PGlite: `notes-postgres.test.ts` took eight cases of
  `sqlite.test.ts` that no suite held on PostgreSQL. The rule of #222 was the method: list the cases
  of a file before it goes, and decide case by case.
- **Found, and not fixed here: `pair --workspace` refuses on a worker with a database.**
  `checkWorkspace` of `cli.ts` reads the workspaces of `FRUITBACK_CLIENTS`, which a worker with a
  database has not had since FRU-225. The case that held the command on a session file went; a
  reviewer pairs from the console.

## The rate limit and the cache, behind a Kv (FRU-49)

`cache.ts` and `rate-limit.ts` each kept a `Map` of their own, reached directly. The ticket asked for
both behind a replaceable store, because two replicas behind one load balancer have two rate limits
and the operator who started the second one is told nothing.

**The interface is `get`, `set` and `incr`, each with an expiry, and nothing else** — what both callers
need, and what every candidate store implements the same way. `kv.ts` holds it and the one
implementation this worker ships, in memory, built once per process and handed over in
`RequestContext.kv` like the store.

**Values are strings**, the memory store included. A store that kept objects would take a value a
remote store cannot hold, and every test written against it would pass. `kv.test.ts` is a contract
suite for that reason, and its integer rules were measured against redis:7: the memory store refuses
to count exactly what Redis refuses.

### Invalidation is a version, not a scan

The old `invalidate(matches)` walked the keys and dropped the ones containing the page URL. Nothing
distributed can answer that question: a `Kv` has no key list, and `KEYS` on a shared Redis is a
production incident waiting for a big enough database.

So a page carries a **version**, an opaque token, and the cache key carries it. A write does one
`set` of a new token, which no reader will ever match. It also closes a race the old version had on
its own: a read in flight while the pin is planted finishes **after** the write and stores an answer
that does not have the pin. Under the old scheme it stored it where the next reader looks — the pin
reads as lost for a whole TTL. Under this one it stores it under a version nobody reads.

The token has a long expiry (a day) and not the cache's. If a version could expire while a slow load
is still in flight, that load could write a stale answer under the version the next reader uses.

### Counting first, and what the window is worth

`incr` comes before the decision, because it is the only atomic step available. Reading a count and
then writing it lets a burst of parallel requests all read the same low number and all pass — on a shared
store, that is a bypass with no ceiling at all. The cost is that a refused request is counted too, so
a caller that keeps sending stays refused.

The window is **two fixed windows, weighted**: the current count plus the previous one, scaled by how
much of it still overlaps the last minute. A true sliding log would be exact and needs sorted sets,
which is a second data structure in the interface for the last few percent of accuracy.

What the estimate costs is bounded, and the bound is proven rather than measured: in any 60-second
interval, with `A` accepted in the older window after fraction `a` of it, the newer window accepts at
most `limit − A(1 − a)`, so the total is at most `limit + A·a < 2 × limit`. With integers that is
`2 × limit − 1` — **39 for the default 20** — and `rate-limit.test.ts` builds exactly that caller and
asserts the next request is refused. A steady caller stays at the limit, and the aligned windows are
also why the boundary is not a reset: a test that crosses one is not a test that flakes.

### An outage refuses, and says so in one place only

A limiter that opens when its store is unreachable is a limiter anybody can open. So a `KvError` from
the limiter is `503 limiter-unavailable`, with the CORS headers the browser needs to read it. **A
`Kv` that stops below the limit answers the same** (FRU-67): the count of the links of an address,
the counts of the invitations and the ticket of the way to Linear are below it, and a database can
answer the first call of a request and not the second. `handleRequest` catches a `KvError` that
nothing below caught; the cache, the batch and its memory still swallow theirs, as before. **One
caller answers for itself: the invitation.** better-auth has kept it when the counts are asked, so a
`503` would say that nothing was done: no message goes out, and the answer says `mailed: false`, as
when a window is full. Three
consequences, all deliberate:

- `/health` never touches the `Kv`, so a store that stops answering does not take the container out
  of the load balancer. It is the same rule that keeps `/health` unmetered.
- The **cache** does the opposite: a `Kv` that does not answer costs quota, never a read.
- A failed invalidation **after** a write also does the opposite, and that one is the subtle case. The
  issue exists by then. `502` tells the widget to keep the note and retry, and the retry plants it a
  second time — the worker cannot tell. So it answers `201` and logs, and the pin shows up one TTL
  late.

### Redis, built and taken out

The first version of this ticket shipped a Redis implementation: a RESP2 client over `node:net` with
no dependency, verified against a real Redis with ACL users, and reviewed over four rounds. It was
removed before merging, on the maintainer's decision, for two reasons:

- the deployment is one container behind Traefik, where the memory store is already the right
  answer, and nothing needs a second replica;
- nearly every defect the reviews found was in that client or in its parity with the memory store.
  Code nobody runs in production goes on collecting those, with nobody to see them.

What it learned is written up in FRU-67: the atomic `INCR` and `PEXPIRE` script, the timeout that
destroys a pipelined connection, one URL parser for the boot check and the client, `AUTH` for a
named user with no password, the 2^53 ceiling, and TLS as the maintainer's call. So is the option to
measure first, Traefik's `RateLimit` middleware. The removed code is in the history of PR #46.
A second Redis client (PR #235) was closed unmerged on 2026-10-13, for the PostgreSQL store below.

### The Kv in PostgreSQL (FRU-67)

Decided on 2026-10-13: no Redis. PostgreSQL is required for the Cloud and is to be for every worker,
so it is the one store that replicas share, and a second system for a few counts is one more thing
to run. `kv-postgres.ts` is the store, `kv` its table (migration `0006_kv`, generated after `0005_seeds`), and `kvFor`
gives it to a worker that has `FRUITBACK_DATABASE_URL`.

**Hand-made, after the libraries were read.** None covers the uses of the `Kv`: Keyv, unstorage and
`@fedify/postgres` keep strings and have no `incr` (counting with Keyv is a `get` then a `set`:
2001 of 4000 counts kept, measured); `rate-limiter-flexible` has the atomic `incr` and keeps
integers only, and its statement is the one written here; better-auth limits its own routes; pg-boss
and graphile-worker are job queues. Two libraries and two tables outside Drizzle, for eighty lines.
The comparison, with its versions and its sources, is a comment of FRU-67.

- **`incr` is one `INSERT … ON CONFLICT DO UPDATE … RETURNING`**: PostgreSQL locks the row, so no
  transaction and no advisory lock, and one round trip. A row whose instant is past starts again in
  the same statement. A live row that holds no canonical integer, or one past 2^53, is left as it is
  and the call rejects: the `WHERE` of the update is a `CASE`, because the two sides of an `AND` may
  be evaluated in any order and the cast of a word is an error.
- **The clock is the one of the database** (`clock_timestamp()`), one for every replica.
- **A write does not wait for the disk**: `quietly` sets `synchronous_commit` to `off` for the
  transaction of its statement, with `set_config(…, true)` in a common table expression that the
  statement reads. Measured on PostgreSQL 17.11 in a local container, two connections, 2000 counts
  each on one key, three runs: 700 to 2000 counts a second on an ordinary table, 6800 to 15600 on
  an `UNLOGGED` one, 8600 to 16100 with this. `UNLOGGED` was not taken: Drizzle 0.45.4 cannot
  declare it, so the migration would be edited by hand, and the table would be absent from a
  replica. What is lost is the last few hundred milliseconds of counts when the server crashes.
  For one request, the limiter (`incr` and `get`) costs 0.35 ms at the median here, 1.55 ms when it
  waits. **The numbers are of a laptop disk under Docker: the ratios hold, not the values.**
- **Expired rows go as calls come**: at most `SWEEP_BATCH` at a time, at most once in
  `SWEEP_INTERVAL_MS` for a process, and again at the next call when a batch came back full. No
  task and no timer. A row that another statement holds is skipped (`SKIP LOCKED`).
- **What is not done: the read cache still goes through the `Kv`.** When the notes of a page are read
  in PostgreSQL (a site whose notes stay in Fruitback), a cache in PostgreSQL saves nothing: a miss
  is one read of the `Kv`, the read of the notes, and one write, where the read alone was enough.
  Measured: 0.42 ms for a miss, 0.17 ms for a hit, against a read of the notes that is one
  statement too. It still saves the quota of a tracker (Linear, GitHub) for every replica at once,
  which is what it is for. To do next, in a ticket of its own: do not cache what is read in the
  database of the worker.

### What this does not do

The in-flight promise stays per process, and it cannot be otherwise: a promise does not cross a
process. Ten visitors on one replica still cost one call; ten replicas cost ten. That is the
degradation the ticket asked to have written down rather than discovered.

## Several notes in one request (FRU-124)

- **`POST /feedback` with an array is a batch; an object is one note**, as before. The relay of the
  extension, CORS and the list of paths do not change. The worker offers a batch in the envelope of
  `GET /feedback` (`batch: { max, maxBytes }`), as it offers `stages`. A widget that gets no `batch`
  sends its notes one by one, so a worker of before never receives an array.
- **`max` is half the limit of a minute, ten at most** (`maxBatch`), and `maxBytes` is the cap of the
  body, which does not move for a batch. The widget cuts its drafts into as many requests as it needs.
- **Every note is read before anything is written**: a batch with one thing that is not a note, the
  same note twice, or two clients is refused whole (`400`). One identity, one place (`?destination=`)
  for the whole batch.
- **The N − 1 other notes are counted by the limiter after the body is read** (`chargeRateLimit`, with
  the amount of `Kv.incr`), before any write.
- **A store groups a batch with `createBatch?`**: Linear writes a parent issue, which holds no note
  and is no pin, and one sub-issue for each note, which keeps its note and its state. A store without
  it gets one `create` for each note (`createAll` in `batch.ts`).
- **One answer for each note, in order**: `201` when every note was kept, `207` when some were, `502`
  when none was. **A note kept in the last ten minutes answers its issue again** and is not planted
  twice: `note.id` is the key, in the `Kv`. That is what a widget sends again after a `207`.
- **A parent whose sub-issues Linear all refused is kept, and used again** (FRU-195). The request
  answers `502` and the parent stays in the team with no sub-issue. The worker remembers it in the
  `Kv` for the ten minutes of a note, by note and by place (`batchMemory` in `batch.ts`), and the next
  attempt for one of those notes writes its sub-issues under it: one parent for a batch, not one for
  each attempt. The note of a `207` that is sent again goes under the same parent too. **The worker
  archives nothing and changes nothing in the workspace of a team**: it calls `issueCreate` and no
  other mutation of an issue, so this asks no permission more than a batch did. **The parent is
  forgotten only when Linear says it is gone** (`PARENT_GONE` of `linear.ts`), and the attempt after
  it writes a new one: holding on to it would refuse the notes for ten minutes. A rate limit, an
  outage or another refusal keeps it, and the next attempt still writes no second parent. A `Kv`
  that does not answer costs a second parent, never a note. An empty parent that nobody sends again
  stays: the team deletes it.
- **Measured on a real Linear on 2026-10-26** (FRU-195, a team of essays, every issue removed
  after). A batch of two notes made a parent and two sub-issues, whose `parent` reads back as it.
  A sub-issue refused (a label that does not exist) left the parent with no child. A parent
  **archived** or **in the trash** still takes a sub-issue. A parent **deleted for good**, or an id
  that never existed, answers HTTP 200 with `INPUT_ERROR` and « Entity not found in
  validateAccess: parentId »: that sentence is `PARENT_GONE`. A team that the key may not reach
  answers « Entity not found: Team » the same way. Not provoked: a rate limit of Linear.
- Not done: the delivery of an address that receives (FRU-122) does not carry the id of its batch.

## Who may read a pin

### The rules, in short

- **`read: 'public' | 'authenticated'`** (FRU-40), per client or worker-wide. `public` stays the
  default — that is compatibility, not security, and the exposure is made _sayable_ instead: the boot
  log names every client whose pins anyone can read, and `/health` **counts** them without listing
  the ids.

### The reasons, and the history

- **`GET /feedback` used to answer anyone who could build the URL.** Every note, its author and the
  team's replies were readable by any visitor of the client's site, and by `curl` — which is why
  hiding pins in the browser was never the fix. `read: 'public' | 'authenticated'` is (FRU-40), per
  client in `FRUITBACK_CLIENTS` or worker-wide via `FRUITBACK_READ`.
- **The extension is a different problem.** It settles _visibility_ — the pins leave the visitor's
  DOM. It settles nothing about _authorisation_: the endpoint stays open and `curl` still works.
  Building FRU-41 without this ticket hides the comments in the UI and leaves them in the API.
- **`authorizeRead` runs before `cached`, and the guard is `stub.calls`, not the status code.** A
  gate moved below the cache still returns `401`, so asserting the status cannot tell the two apart
  — it was measured passing against exactly that mutation. What it costs is a Linear call per
  unauthorised request, so the test that pins the position asserts **no call reached Linear**. The
  warm-cache test is a narrower guard: it catches a cache-hit fast path that answers before the gate.
- **`public` stays the default, and that is compatibility rather than security.** Defaulting to
  `authenticated` would blank the pins on every upgraded worker with no error anywhere, and the
  operator would hear about it from users. The exposure is made _sayable_ instead: the boot log names
  every client whose pins anyone can read, `/health` counts them. Loud beats silent both ways.
- **`/health` carries a count, never the ids.** It needs no authentication either, so listing client
  ids would hand over the map the worker serves. The boot log names them, where only an operator looks.
- **A client that requires a token and has no key to check one is refused at boot.** The trap is
  inheritance: `read` is inherited from the worker-wide default, `identitySecret` deliberately never
  is, so flipping `FRUITBACK_READ` can make a client unreadable without its own entry changing.
  `unreadableClients` names them; the alternative is a permanent `401` that looks like a broken widget.
- **A `401` on a read leaves the pins where they are.** Same rule as an unreachable worker: losing
  what is correctly on screen reads as "my notes are gone". Mutation-tested — blanking on a failed
  read fails `embed.test.ts`.
- The switch is applied in **`toNoteIssue`**, which both the real Linear and the in-memory one go
  through, rather than only through the query's `first:` argument. `first: 0` is an assumption about
  what Linear accepts, and this promise should not rest on a backend behaving a particular way.
- **A comment body is `textContent`, never markup.** It is Linear markdown written by anyone who can
  comment on the issue, rendered inside someone else's page; treating it as HTML would make the
  feedback widget the way into their site.
- Sorted oldest-first in the worker, because Linear answers newest-first and a conversation reads the
  other way. Capped at `COMMENTS_PER_ISSUE` — a longer thread belongs in Linear, which the pin links
  to.

## The team's replies

- **Comments come from Linear on every read** (FRU-13), and close the loop: someone leaves a note,
  the team answers in the issue, and the answer appears where the note was left rather than in an
  inbox the reporter does not have.
- **Absent and empty mean different things.** No `comments` field at all means the worker was not
  asked for them, and the widget says nothing; `[]` means it asked and there were none, and the
  widget says so. A client with replies switched off must not read as a team that never answered.
- **A reply has one way to its store** (FRU-712): `writeReply` of `reply-routes.ts` reads the note in
  its store, asks whether that store takes a reply, and writes it there. The widget
  (`POST /feedback/<id>/replies`) and the panel of a note in the console
  (`POST /console/workspaces/<id>/notes/<note>/replies`, `console-replies.ts`) both call it; the
  console reaches it through the seam `replyToNote` that `app.ts` hands to `handleConsole`, as
  `readNote`. Whoever reads the note in the console replies, named by their account; a task written
  by hand is in no thread and takes none, as for `reply_to_note` of `/mcp`.
- **`showComments` is on by default and is a real switch**, per client or worker-wide
  (`FRUITBACK_HIDE_COMMENTS=1`). Under `read: 'public'` it is the only thing between an issue thread
  and anyone who can load the client's page; under `read: 'authenticated'` (FRU-40) it is back to
  being the editorial choice it should always have been, because the reader is someone the worker
  checked.
- **A connector of a workspace has its own settings** (FRU-102), in one JSON column `settings` of
  `connectors`, read by `connectorSettingsOf` and written by `setConnectorSettings`. The next setting
  of a connector needs no migration. `connectors.ts` applies them to the store of the connector:
  - `showComments: false` takes the replies away; `true` keeps what the worker decides. It can never
    show what `FRUITBACK_HIDE_COMMENTS=1` hides.
  - `stages` holds the exceptions to the projection by type, by **id** of the state, never by name: a
    state that is renamed keeps its colour. A state with no entry takes the stage of its type
    (`stageForLinearState`). `GET /console/workspaces/:id/connectors/:id/states` lists the states of
    the teams the sites of the workspace send to, with the stage of each type.
  - A change reaches the next read of the tracker. The read cache keeps an answer for its TTL.
- **A connector can have a name that its workspace gives it** (FRU-404): several connectors can
  reach one source, and their `label` is the worker's (`Linear · Camille`, `GitHub App · acme`), which
  the console reads to say how each is connected. So the name is its own column, `connectors.name`
  (migration 0029), NULL for none, and `renameConnector` writes it alone. `POST
  /console/workspaces/<id>/connectors/<connector>` `{ name }` answers the connector, for
  `manage-workspace`, with the rule and the code of the name of a workspace (`invalid-name`); `null`
  or an empty name takes it away. `connectorView` answers `name` only when there is one. A GitHub App
  installed again keeps the name, as it keeps its connector.
- **The list of the connectors says the health of each one** (FRU-714), for the table of the
  Connectors screen: `health: { failing, notes?, lastDeliveredAt? }` in `GET
  /console/workspaces/<id>/connectors`, read beside the list with two grouped statements.
  - `failing` is `waitingDeliveries`: the deliveries of the connector that did not arrive, tried
    again or given up. A tracker has none: it takes a note in the request, or refuses it there and
    the widget keeps the text, so a tracker with `failing: 0` and no `attention` is healthy.
  - `notes` is `byConnector` of the index: the notes of the workspace with this `connector_id`, as
    the chip of its place counts them. 9 to 15 ms for 60,000 notes of one workspace (190,000 in the
    instance), by `note_index_by_workspace`; an index of `(workspace_id, connector_id)` made it 3 to
    8 ms and cost each note written, so it was not taken. An index that does not answer costs
    `notes` only.
  - `lastDeliveredAt` is `connectors.delivered_at` (migration 0054): `settleDelivery` writes it in
    the statement that removes a delivery that arrived, and `noteDelivered` when a tracker took a
    note (`delivering` of `connectors.ts`). A later moment is never replaced by an earlier one. A
    connector of before has none until its next send arrives.
  - Deliveries that do not answer leave `health` out, and the console reads the list of each address,
    as before: no count is not « none waits ».

## Where a note is stored

### The rules, in short

- **`store.ts` is the interface.** `findForPage` states the _intention_, not the method — Linear
  filters by substring, SQL does a `WHERE`, and exposing a `contains` filter would have made
  Linear's trick the contract.
- **A write reads one note, through `findNote` of `store.ts`** (FRU-499): a reply, a verdict, an edit,
  a status, and the MCP writes. The worker's store reads one row and its newest replies; a store with
  no `findNote` reads the page and picks the note. Never `findForPage` and a `find` in a route.
- **The cap of the replies is in the SQL** (FRU-499): a `LATERAL … LIMIT COMMENTS_PER_ISSUE` on
  `note_comments_by_note`, so a long thread sends twenty rows, not all of them.
- **Every state the deprecated flag can be in says something at boot** (FRU-54).
  `fakeLinearIgnoredReason` answers when the flag lost — to `NODE_ENV=production`, or to an explicit
  `FRUITBACK_STORE`. `fakeLinearDeprecationNotice` answers when it selected the memory store, and
  when `FRUITBACK_STORE` took precedence over it and the flag is a stale line somebody can delete —
  **precedence, never that the store is in use**, because an explicit `memory` is still refused under
  `NODE_ENV=production` and the notice would otherwise print one line above the boot failure that
  says so. The two are mutually exclusive by construction, and a test pins that over every
  environment it enumerates. **FRU-33 shipped only the first**, which reached every operator except the ones
  still relying on the flag — the inverse of who a deprecation notice is for. `server.ts` has no test
  of its own, so the boot line is asserted on its **source**: the notice's own cases all stay green
  with the call deleted, and the warning then reaches nobody.
- **A row is parsed, never trusted**, in every connector. A malformed one costs that pin; the page
  keeps its other notes. `sqlite.ts`'s `insert` and `select` are `async` so a failure to open the
  file rejects rather than throwing synchronously.
- **Every store passes `store-conformance.test.ts`** (FRU-34). The cases live in
  `store-conformance.fixture.ts`; each store gives a subject that opens it against a double that keeps
  what it receives. A step a store cannot do is a string reason, reported as skipped, never as passed.
  The outage case goes through `handleRequest`, because the promise is the `502`, not the throw. The
  store matrix in `docs/self-hosting.md` is compared with each store's `stages`, reply cap and `devOnly`.
  On a worker without `FRUITBACK_CLIENTS`, a read that names no client gets every note on the page, on
  every store. A store that routes by client is tested with a second tenant, and a remote store with a
  rejected `fetch` and an unreadable body as well as an error status.
- **`linear-memory.ts` keeps its name and its import of `toNoteIssue` on purpose.** That coupling is
  the feature.
- **`github.ts` signs in as a GitHub App, never with a personal token** (FRU-32). An RS256 JWT from
  `node:crypto` buys an installation token narrowed to **one repository**, cached per repository until
  five minutes before it expires. Concurrent reads share one mint, a failed mint is not kept, and a
  `401` drops the token. The installation is found from the repository, so there is no variable for it.
- **GitHub's `labels=a,b` is AND** (measured on `cli/cli`: 42 for one label, 22 for the pair). It is
  what keeps one client's pins off another's site. A count at the
  page size proves nothing: the first check compared three counts of 100. GitHub also splits the value
  on commas, caps a label at 50 characters and ignores case, so `githubLabelName` hashes any client
  label that is not plain lowercase, or that already has the shape of a hash — on the write and the read
  alike. `matchPage` rechecks every label on the row, and the client the note names.
- **A Linear read selects by team and page, never by label, and reads the client in the note**
  (FRU-138). A team can refuse `issueLabelCreate` to the key, and it does to an application that is a
  member of no team (measured). The write then makes the issue with no label, and a read that
  selected by label never showed that note again. The labels stay, when Linear allows them, for the
  people who triage. The client is also looked for in the
  description, as a substring, so the notes of another client of the team do not fill the pages a
  read walks; the exact comparison is in the code.
- **A GitHub read lists the client's newest 100 issues by label, and searches only past them**
  (FRU-500), then re-checks `note.page.url`. A site with fewer issues costs one call, as before; a
  larger one costs a second call, a search for the page, whatever its number of issues. Search is 30
  requests a minute: the read cache stands in front of it, and a search GitHub refuses for its rate
  keeps the newest notes and says so in the log.
- **A label that cannot be created stops a GitHub write.** A read finds a note by its labels, so an
  issue without them is a note nobody sees again. A `502` keeps the note in the widget.
- **No parameter properties in the worker.** `constructor(readonly status: number)` is TypeScript that
  Node's type stripping refuses, and every test file that imports the module fails to load. `tsc`
  accepts it.

### The reasons, and the history

- **`store.ts` is the interface, and it existed before it was named** (FRU-29). `app.ts` used to
  select between the real and the in-memory module through
  `Pick<typeof realLinear, 'createNoteIssue' | 'fetchNoteIssues'>` — two methods, two
  implementations, an interface discovered by accident. `NoteStore` writes it down so SQLite
  (FRU-31) and GitHub (FRU-32) are implementations rather than new branches.
- **`findForPage` states the intention, not the method.** Linear filters server-side with
  `description: { contains: … }`, GitHub lists issues by label, SQL does a `WHERE`, and a store with no
  search would walk everything. Exposing a `contains` filter on the interface would have made
  Linear's trick the contract.
- **The old `Routing` mixed two things, and the split is the point.** `ClientPolicy` — `showComments`,
  `identitySecret`, `read` — is what the _worker_ decided, whatever store is behind it. `teamId` and
  `projectId` went to `linear.ts`, where a team means something. `resolveClient` hands the client
  entry on whole, and **each store reads its own fields from it**.
- **`store.scope(client)` is what took `teamId` out of the read cache key.** The worker was building
  its key from `routing.teamId`, so the read path knew that stores route by team. Only the store
  knows what identifies a tenant — a team for Linear, an `owner/repo` for GitHub, nothing for a
  single-file SQLite. The client id stays in the key regardless, which is what keeps two clients
  sharing one team from sharing an entry.
- **`linear-memory.ts` is a `NoteStore` now but keeps importing `toNoteIssue` from the real
  connector, on purpose.** That coupling is the feature: an issue is stored as the description
  `buildIssueDescription` produces and read back through production's own mapping, so a broken round
  trip breaks the playground too. Renaming the file to something provider-agnostic would advertise an
  independence it should not have.
- **The store is built once per process, by the transport.** `createFruitbackServer` constructs it
  and every request gets it through `RequestContext`. It began as `storeFor(config)` inside the two
  handlers, which is invisible for Linear and the in-memory one — both stateless closures — and
  would have opened a SQLite connection per request the moment FRU-31 landed. Caught in review, not
  by a test, because nothing observable was wrong yet. The tests that hold it now assert the handler
  used the store it was **given**: a Linear stub left untouched is the proof it built none of its own.

## Which store, and who validates it

- **`FRUITBACK_STORE` selects the connector, and each connector validates its own environment**
  (FRU-33). FRU-29 named the interface but left the worker Linear-shaped anyway: `WorkerConfig`
  carried `linearApiKey`, `linearTeamId` and `linearProjectId`, so every module that could read the
  config could read one provider's credentials — and `readConfig` checked those three for **every**
  deployment, so a SQLite worker (FRU-31) would have been refused at boot for a missing Linear key.
- **What the worker keeps of a store is a name and a way to build one.** `StoreConfig` is
  `{ provider, create() }` and nothing else; a test asserts exactly those two keys, so the next
  provider's fields cannot arrive here either. `storeFor` is now one line.
- **`store-config.ts` is the mechanism, `stores.ts` is the registry**, and they are two files because
  the connectors import `defineStore` — holding the list in the same file would make it and
  `linear.ts` import each other. A new store is one entry in `STORE_SPECS`.
- **A store names its own environment variables.** `envNames` is required per field, so a boot
  diagnostic says `LINEAR_API_KEY` and never `apiKey` — mutation-tested, and the mutation also trips
  three older tests, which is how load-bearing that diagnostic is. test:`never reports a field name from
  any store` asks it of every spec rather than of Linear.
- **An unknown provider and a dev-only one in production are both refused, never defaulted.** A typo
  falling back to Linear would send a worker configured for SQLite to an API it has no key for; and
  feedback accepted into RAM behind a green health check is worse than a worker that will not start.
  That second guard is the one thing this ticket had to generalise without loosening.
- **`FRUITBACK_FAKE_LINEAR=1` still works, and it _degrades_ where `FRUITBACK_STORE=memory` is
  refused.** The asymmetry is deliberate: a flag a container inherited must not stop it serving
  production, while a provider somebody deliberately named must not be silently swapped for another.
  So the sugar falls back to the real store and says so in the log; the explicit selection is refused
  at boot. `pnpm dev` and the E2E suite use the new spelling, which is what keeps the selection path
  exercised outside the unit tests.
  - **The deprecation warning it shipped with fired only when the flag lost** (FRU-54), which is the
    inverse of who it is for: the operator who needs to hear it is the one the variable still works
    for, and that deployment booted in silence. There are now two halves and they are exhaustive —
    `fakeLinearIgnoredReason` when it got the process nowhere, `fakeLinearDeprecationNotice` when it
    selected the memory store or when an explicit `FRUITBACK_STORE` took precedence over it and the
    line is simply stale. **Precedence, not use**: an explicit `memory` is refused under
    `NODE_ENV=production`, so a notice claiming the store was selected printed directly above the
    boot failure that refuses it. That last state was silent on **both** halves before, because neither owned it.
  - `server.ts` opens a socket and has no test, so the boot line is asserted on its **source**, the
    way `embed.test.ts` asserts the widget's transport. Without that, deleting the `console.warn`
    leaves every case of the notice green and the warning reaching nobody — the shape of defect this
    repository keeps paying for.
  - The reason the flag is kept alive is the `.env` files and compose stacks that predate FRU-33.
    **No script, package manifest or workflow here selects a store with it** — `store-config.ts`'s own
    docstring said it was in `apps/worker/package.json` and the CI workflow for a round after that
    ticket moved both. The tests still set it, deliberately: `stores.test.ts` covers the flag itself,
    and `app.test.ts` covers what a container inheriting it does under `NODE_ENV=production`, which
    an explicit `FRUITBACK_STORE=memory` cannot stand in for because it is refused outright.
- **`/health` answers `store: '<provider>'` instead of `fakeLinear: true`**, always. Which store a
  process runs on is exactly what an operator cannot tell from a green check, and naming one provider
  in the answer was the last place the endpoint assumed there was only ever one. Compared exactly in
  `app.test.ts`, on purpose: this endpoint is public, so a field appearing on it has to be written
  down.
- **A short `FRUITBACK_IDENTITY_SECRET` used to answer `missing:` and then nothing.** The field failed
  the schema, matched no entry in `NAMES_BY_FIELD`, and the list came back empty. Fixed in passing
  here, and test:`answers no empty diagnostic` walks every way of making the config invalid rather than the
  one that was noticed.
- **Still Linear-shaped in one place, and left there on purpose**: `apps/worker/src/linear-memory.ts`
  keeps its name and its import of `toNoteIssue`. See _Where a note is stored_ — that coupling is the
  feature.

## SQLite, and what a second connector actually proved

- **`sqlite.ts` is the connector that had to be uncomfortable** (FRU-31). One implementation of
  `NoteStore` proved nothing; GitHub Issues would have proved almost as little, since markdown bodies,
  labels and full-text search are Linear's shape under another name. SQLite shares none of it — no
  description, no `contains` filter, no labels, no workflow states.
- **It found exactly two places the interface leaked, and both were ours.** `NoteIssue.url` was
  required, and the only way to satisfy it was to invent a URL for a store with no web page; it is
  optional now. And the widget's thread said **"sur Linear"** — a vendor name in a widget that is not
  supposed to know which store answers, the same defect `store-unavailable` fixed in the error codes.
  Everything else fitted, which is the result the ticket was for.
- **`findForPage` gets to be a plain equality here**, where Linear can only filter by substring and
  re-checks afterwards. That is the payoff of naming the intention rather than the method.
- **The connection is shared per path, and the store object is not.** `handleRequest` still falls back
  to building a store when the transport did not hand it one, so without the shared handle that path
  opens a database per request — the hazard FRU-29 was written to prevent. The test asserts **how
  many handles were opened**, not `connections.size`: the map is keyed by path, so a `connect` that
  stopped reusing overwrites the entry and leaves the size at one. Both weaker spellings were measured
  passing against the mutation before this one was written.
- **There is nothing to project onto `NoteStage`.** The column _is_ a stage, so `stageOf` only applies
  the contract's own tolerance — an unrecognised value colours the pin rather than hiding the note.
- **A row is parsed, never trusted.** The file sits on a volume an operator can edit and a restore can
  be older than the code. A malformed row costs that one pin; the page keeps its other notes.
- **`insert` and `select` are `async` so a failure to open the file rejects rather than throwing
  synchronously.** `connect` throws before any `await`, and `app.ts` happens to catch it either way —
  but a caller reaching for `.catch()` would have been bypassed on the one path that matters, a volume
  nobody mounted.
- **`sqlite3` is in the runtime image for one reason: the backup line in
  [self-hosting.md](../self-hosting.md)** (the README until FRU-26 moved it). The store needs
  nothing installed; `.backup` needs a binary, and it is the only safe way to copy a live database.
  Measured in a container: `fruitback.db` was 4 KB while `fruitback.db-wal` held 53 KB, so a `cp`
  of the `.db` alone would have lost the note that had just been planted.
- **Verified in the container, not only in `node --test`**: boot on `FRUITBACK_STORE=sqlite`, `/health`
  answering `store: sqlite`, a note posted and read back, the pin surviving `docker restart`, and the
  documented backup command producing a file that holds the note.
- **`resolveClientIp` is security-relevant.** The client IP is the entry `TRUSTED_PROXY_HOPS` from
  the **right** of `X-Forwarded-For`, because the left of an appended chain is what the caller wrote.
  Reading the leftmost entry makes the rate limit bypassable with one header. An earlier version of
  this line said each proxy appends and that the leftmost entry is correct behind Cloudflare. Neither
  was measured. FRU-50 measured nginx appending, and Traefik and Caddy replacing by default.
- **`FRUITBACK_CLIENTS` makes one worker serve several client sites** (FRU-15). It maps a
  `clientId` to a team, a project and the origins that client may be embedded on. Absent, nothing
  changes: one team, one project, `client` optional on a read.
- **Configured, a client has to be named on both paths** — the `client` parameter on a read,
  `note.client.id` on a write — and an unknown one is refused. A read that named nobody used to
  answer with every note on that URL, which on a shared worker is one client reading another's
  feedback; a write that names nobody would land in the default team, which is the same leak facing
  the other way. The read cache key carries the team for the same reason.
- **`normalizeClientId` runs before the id is used for anything**, and that ordering is the whole
  point. The id does three jobs — it picks the route, it builds the `fruitback:<id>` label a read
  filters on, and it keys the cache. Normalising it for the route alone put a note in the right team
  under `fruitback:  acme  ` while its owner's clean read asked for `fruitback:acme` and found
  nothing: authorised at both ends, invisible in between. The write path normalises it into the note
  the same way it re-canonicalises `page.url`, and for the same reason.
- **`clientId` is client-asserted**, and FRU-9 did not change that: identity tokens say who the
  _reporter_ is, not which client the page is. `origins` is what turns the claim into something
  checkable against the browser's own header — the trust level CORS gives, and strictly more than
  nothing. Do not describe it as authentication.
- A malformed `FRUITBACK_CLIENTS` is refused at boot rather than ignored, and named on `/health`.
- The rate limiter counts in the `Kv`: in the database of a worker that has one, shared by its
  replicas (FRU-67), and in the process otherwise, **per replica**, so N containers multiply the
  ceiling by N.
- Tests drive `handleRequest` with plain `Request` objects against a stubbed Linear
  (`linear-stub.fixture.ts`); no container needed. The assertion that matters most is that the stored
  description parses back into the exact note that was posted.
- **`reporter.verified` is the worker's word, never the client's** (FRU-9). Anything arriving with
  that flag has it stripped, whatever else it says: without that, a browser posting
  `reporter: { name: 'CEO', verified: true }` reads in Linear exactly like an identity this worker
  checked. `identity.ts` sets it only after verifying a **standard compact JWT (HS256)** against the
  client's `identitySecret` (or `FRUITBACK_IDENTITY_SECRET` on a single-client worker), so a client
  site mints one with whatever library it already has.
- **`alg` is asserted against the token, never read from it.** That interoperability is what makes
  the header an attack surface: a verifier that trusts the token's own algorithm accepts `alg: none`
  and validates everything. Anything but `HS256` is refused before a byte of the signature is looked
  at, and the signing input is `header.payload` so swapping the header breaks the signature. Both are
  tested, and both tests fail if the check is removed.
- **The identity token arrives in an `Authorization` header, never in the note.** The note is stored
  verbatim in an issue description anyone with workspace access can read, so a credential in there
  would outlive its expiry by months.
- A token that fails to verify is a **401**, not a downgrade to anonymous: a site that meant to
  identify someone and got it wrong should hear about it, rather than have a broken integration go
  unnoticed for a month. No token at all is fine and stays the default.
- `exp` is **required** in the claims — a token that never expires is a password. Signatures are
  compared in constant time, because a `===` on the base64 leaks how much of it was right.

## GitHub Issues, and the stages it cannot say (FRU-32)

- **The ticket's own test was the cost, and the cost was low.** `NoteStore` gained one optional field,
  `stages`, and `app.ts`'s read path one line. Everything else is `github.ts`, one entry in
  `STORE_SPECS`, and the configuration around it.
- **What did not project was the vocabulary.** There are five `NoteStage` values because Linear has five
  state types. GitHub has `open` and `closed`, plus a `state_reason` on a close. Three stages come out
  of that honestly: `open` is `new`; closed `not_planned` or `duplicate` is `closed`; any other
  close is `done`, a close with no reason included, because those predate `state_reason` and meant
  done. The ticket also offered dedicated labels for `todo` and `progress`. Not taken: a label a team
  has to remember to apply is a state the connector invents.
- **So a store declares the stages it reports, and the panel offers only those.** `stages` travels on
  every read, pins or none. Derived from the pins on screen instead, an empty page, or a page whose
  pins are all open, would offer the wrong boxes. It is a read-envelope field, so `NOTE_VERSION` stays
  where it was, and `offeredStages` answers every stage for a worker from before this ticket. The
  list is not in `ConfigStore`, which persists to `localStorage`: a stored copy would outlive a change
  of store. A stage the reporter hid stays hidden in the config, so a worker that reports it again
  shows the reporter's choice.
- **The stages are the ones of the tracker that answers for the site** (FRU-201). A site that sends
  to a connector of its workspace is read there, so `createRoutedStore` answers `stagesFor(client)`
  from the store of that connector, and the store of the worker only for a site with no destination.
  A worker on GitHub (three stages) whose site sends to Linear (five) offered three until then. A
  site read in several places gets every stage one of them reports, in the order of `NOTE_STAGES`.
  The other direction has its test too (FRU-357): no connector of a workspace says three stages yet,
  so a fake one stands for GitHub, and a worker with five offers its site the three of GitHub.
- **A GitHub App, never a personal token.** A personal token does not expire and reaches every
  repository of its owner. The JWT is RS256 through `node:crypto`, `iat` sixty seconds back and `exp`
  nine minutes ahead. It buys an installation token narrowed with `repositories` to one repository,
  cached per repository until five minutes before `expires_at`. Concurrent reads share one mint, a
  failed mint leaves the map before any waiter sees it, and a `401` drops the token. The installation
  is found from the repository (`GET /repos/{owner}/{repo}/installation`), so a client repository in
  another organisation needs no variable of its own.
- **The read lists by label, and searches only when the list is full** (FRU-500). Listing
  `labels=fruitback,fruitback:<client>&state=all`, the newest 100, spends the ordinary budget and
  reaches a note the moment it is made. When those 100 are full, older issues exist, and a search
  `repo:… is:issue label:"…" "<page URL>" in:body` reaches the notes of the page among them in one
  call: measured on `cli/cli`, 2026-10-30, a URL written only inside a fenced JSON block, as the note
  is, is found by its exact phrase and by a prefix of it, and a URL one character off finds nothing.
  The exact `note.page.url` re-check does the rest. The search API allows 30 requests a minute and
  1,000 results; a page with more than 1,000 notes keeps its newest. A URL longer than the 256
  characters a search holds is searched by a prefix ending on a `/`.
- **`labels` is AND, and that is the client isolation.** Measured on `cli/cli`, 2026-09-14: `bug` alone
  filled a page of 100, `gh-codespace` gave 42, and `bug,gh-codespace` gave 22, every row carrying
  both. The first comparison proved nothing: three labels, three counts of 100, each one the page size.
- **The cost of a read is stated rather than hidden.** One list call, plus one search when the site
  has more than 100 Fruitback issues; before FRU-500 the store walked ten pages and lost the pins
  past the 1,000th. Comments cost one or two calls for each pin of that page that has any. The read
  cache is what stands between this and the budgets. A read gives up after 10 seconds
  (`READ_TIMEOUT_MS`), a write never: a note GitHub makes after the worker gave up would be made twice.
- **Conditional requests were planned and taken out before a line was written.** A `304` costs no quota,
  but how GitHub's ETags behave across an hourly token change was not measurable here, and a second
  cache under `cached()` is one more thing to keep in step with the page version. It is the next lever
  if the budget bites.
- **A label that cannot be created stops the write.** `422 already_exists` is success. Any other failure
  is a `502`, so the widget keeps the note: an issue without its labels is one no read finds.
- **Pull requests come back from the issues endpoint**, and are dropped by their `pull_request` key.
- **A client's label is a name GitHub keeps as written, or a hash** (found in review, in two rounds).
  GitHub splits `labels` on commas, limits a name to 50 characters, and compares names without case:
  measured on `cli/cli`, `labels/BUG` answers the `bug` label and `labels=BUG` counts what `bug` counts.
  The first fix kept a comma label out of the query, which made the 1,000-issue cap global across
  clients, and it did nothing for `Acme` and `acme`, which would have shared one label and read each
  other's notes. `githubLabelName` is now applied on the write and on the read: a lowercase name of
  50 characters or fewer stays, anything else becomes `fruitback:` and 32 hex characters of its
  SHA-256. `matchPage` still checks every label on the row, without case as GitHub does. A plain name
  that already has the shape of a hash is hashed too, so a client ID cannot take the label of another
  client, and `matchPage` also requires the note to name the client it is read for (both found in
  review). The write stores the normalized client ID in the note, so the check drops no note of its own.
- **A late `401` drops only the token it refused.** Evicting whatever the map held could throw away a
  newer token a concurrent read had just minted.
- **The comment count is a hint.** It comes from the issue list, and a reply can arrive after it;
  `/issues/{n}/comments` has no newest-first order, only `since`. The store reads on while the last page
  is full, two pages at most past the count.
- **Comment lists are fetched four at a time.** Only the pins of the page need them, but a page with
  many pins would otherwise open one request per pin at once, and GitHub's secondary rate limit
  counts concurrent requests (found in review).
- **`constructor(readonly status: number)` stopped six test files.** Parameter properties are
  TypeScript that Node's type stripping refuses, `tsc` accepts them, and every test file whose imports
  reach the store registry failed to load.
- **Not verified against a real repository.** Every call is tested against a fake GitHub built from the
  REST documentation, API version 2022-11-28. The shapes of an issue row, a comment and
  `state_reason` were read from a public repository with `gh api`; nothing was written anywhere.

## The conformance suite, and the matrix (FRU-34)

- **The doubles keep what they receive.** `linear-stub.fixture.ts` answers from a fixed list and records the
  calls, so it cannot serve a suite that writes and then reads. `fakeLinear` and `fakeGithub` in
  `store-conformance.test.ts` store the write and apply the filter of the read. A Linear label belongs
  to one team, and GitHub serves comments oldest first, as the real services do. So client isolation is
  tested where each store puts it: the label filter on Linear, the labels and the note's client on
  GitHub, the `client_id` column on SQLite.
- **The outage case goes through `handleRequest`.** A connector throws `StoreError`, and `app.ts`
  turns it into `502 store-unavailable`. A case that checks only the throw passes with the mapping
  deleted. Measured: a rethrow on the read path, and separately on the write path, fails the case for
  the three stores that can fail.
- **A step can be a string.** The memory store assigns its own states, writes canned replies and has no
  provider. The runner reports that case as skipped. A step that passed with nothing checked would read
  as conformance.
- **The matrix test reads what the code holds**: the stages, the reply cap and whether the store runs
  in production. The reply cap of Linear, GitHub and SQLite comes from each subject, which imports the
  connector's own `COMMENTS_PER_ISSUE`, and a case writes two replies more than the cap. The Replies cell
  of the memory row is prose: the test checks only that it claims no cap. The column that says what
  changes a stage is prose too, and no test reads it.
- **An outage has two shapes, and the Linear store handled one.** The first version of the suite only
  answered `500`. A `fetch` that rejects, which is what a lost network gives, escaped `linear.ts` as a
  plain error and reached the transport as a `500`. GitHub already wrapped it. `graphql` now turns a
  rejected `fetch` and an unreadable body into `StoreError`, and the suite runs all three shapes: an
  error status, a rejected `fetch` and a body that is not JSON.
- **Routing is part of the promise.** Linear and GitHub send a client with its own `teamId` or
  `repository` elsewhere, and `scope` must say so for the read cache. The suite writes and reads a
  client in a second tenant and checks that the default tenant does not see it. SQLite and the memory
  store have one tenant, and say so.
- **Defence in depth shows as a surviving mutation.** Removing only GitHub's client label, or only the
  memory store's client filter, passes: each store has a second layer, the note's client re-check or
  the client label. Removing both fails.
- **A read that names no client.** The memory store returned only the notes with no client. Linear,
  GitHub and SQLite return every note on the page. The suite made the difference visible, and the
  memory store now follows the other three. Only a worker without `FRUITBACK_CLIENTS` accepts such a
  read.
- **The ticket's matrix was wrong in three cells.** GitHub has three stages, not two. Nothing in the
  worker writes SQLite replies or changes a SQLite stage. The Serverless column went, because the
  deployment is Docker only.

## The conformance suites of the accounts and the sessions (FRU-140)

### The rules, in short

- **Every `AccountStore` passes `account-conformance.test.ts`, and every `SessionStore` passes
  `session-conformance.test.ts`.** The cases are in `account-conformance.fixture.ts` and
  `session-conformance.fixture.ts`, written once against the interface. A new implementation adds a
  subject to the test file: test:`runs for every implementation the worker exports` reads the
  exported `create…` functions that answer the type, and fails on one that no subject names.
- **A rule of the interface is a case, and a case has a planted violation.** `VIOLATIONS` in each
  test file gives, for each case, one change that breaks its rule. The control applies the change and
  requires the case to fail. A case with no violation, and a violation for a case that is gone, both
  fail test:`plants a violation for every case, and for no case that is gone`.
- **A violation is a change to the source of the SQLite store**, applied to a copy in a temporary
  directory (`mutatedModule` in `conformance.fixture.ts`). For the accounts that source is
  `accounts-sqlite.fixture.ts` since FRU-150: the worker exports no account store on SQLite, and the
  file stays as the reference of the controls. The text to change is in the test file: a
  change to the store that removes that text fails the control with the text, and the violation is
  written again. Do not weaken a case to make a control pass.
- **A race is a case too, and its violation is a store that waits.** `node:sqlite` is synchronous, so
  no change to the SQLite store loses a race. The cases that run calls at the same moment have a
  store that reads, waits a turn of the event loop, then writes: one account for one address, one
  sign-in for one link, one whole list of destinations for one site, one session for one code, one
  live successor for one token, one end for a token and its successor, no live successor of a
  refresh when the sessions of a member end (FRU-149). On SQLite these cases prove nothing: they are
  there for a store on a network.
- **A rule that a foreign key holds has a store around the real one too.** A destination goes with
  its site, its connector and its workspace, and only with them. Without the key the statement
  fails, and a store that throws proves nothing of the case: the control wants an assertion of the
  case to fail. So the violation removes too much, through the interface.
- **What is true of one file format stays out of the suite**: the bytes of the file and of its
  `-wal`, `PRAGMA user_version`, a blob in a `TEXT` column, the cascade read with the foreign keys
  off, a file of a version before. Those are in `accounts.test.ts` and `session.test.ts`, with what
  `session.ts` does above any store.

### The reasons, and the history

- **The suite reads a store through its interface only.** The purge has no reader in the interface,
  so its case turns the clock back: a row that the purge left answers at an instant before its expiry.
- **`redeemPairing` of `session.ts` purges before it redeems**, so a late code is gone before the
  store compares its expiry. The first version of the case went through that function and passed with
  the comparison removed. The case now asks the store directly, at the expiry and one millisecond
  each side.
- **Two cases were made stricter when they moved.** test:`leaves the token a client just received
  alone when its predecessor is retired` checked the answer of the rotation and not the token in it:
  a store that revoked the whole chain and still answered `rotated` passed. It now uses the token.
  test:`tells a logged-out token apart from a replayed one` checked a refusal, which a replay gets too:
  it now reads `gone` from the store.
- **The ids are a rule.** `acc_`, `ws_`, `site_`, `con_` and `dlv_` with 20 hexadecimal characters:
  they are in the tokens and in `reporter.id` of the notes already written.
- **Not covered, on purpose**: the 100 rows that `deliveries` answers at most, and the walk of the
  `SITE_COLUMNS` of a row that somebody edited by hand.

## The accounts in PostgreSQL (FRU-141)

The first slice of FRU-139 that touches production code. **Nothing changes for a worker that does not
set `FRUITBACK_DATABASE_URL`**: SQLite stays the default. With the variable, the sessions are in the
same database since FRU-142: see the section after this one.

### The rules, in short

- **`FRUITBACK_DATABASE_URL` puts the accounts in PostgreSQL**, and since FRU-150 nowhere else:
  `FRUITBACK_ACCOUNTS_PATH` is refused at boot. Ask `hasAccounts(config)`, and never the field.
- **`postgres.ts` is the one file that names the driver**, as types, and it loads `pg` at the first
  call. A lint rule holds the import. A test held the rest in a process of its own, for a worker with
  no database, until FRU-225 made that worker refuse to start. `/health` opens no database.
- **A route gets the accounts of its request from `app.ts`, never from the context of the
  transport** (FRU-730). `server.ts` hands `handleRequest` no store of the accounts: `app.ts` resolves
  them once (`context.accounts ?? accountStoreFor`) and passes them on, to `getFeedback` as to
  `postFeedback`. Before FRU-730 the read took the bare context, and in production it gave no status
  that a team added, no colour of a tracker and no line of an agent, while every suite was green: the
  suites put `accounts` in the context by hand. `read-accounts.test.ts` reads a page through
  `createFruitbackServer`, the handler of `server.ts`.
- **`Database` is the seam**: `run`, `transaction`, `alone` and `close`. It hands a store the `Db` of
  Drizzle (FRU-180: see _The database in Drizzle_). `createPgDatabase` is the one implementation
  that ships. The tests have a second one on PGlite, in `postgres.fixture.ts`.
- **A `BIGINT` is answered as a number.** Every instant is a `BIGINT` of milliseconds that the worker
  gives, as in the SQLite files, and the driver answers a string for that type by default. The
  schema converts it (`mode: 'number'`), so `account-rows.ts` parses a row of either database.
- **No message holds the address of the database.** It carries the password. A value that is refused
  is named by its variable, and `withoutAddress` takes the address and the password out of what the
  driver says. A database that does not answer is `StoreError`, so `502`, and the reason is in the log.
- **Each connection of the pool has a listener for `error`, for its whole life** (FRU-187). A
  connection that the server closes emits `error`, and with no listener the process stops. The pool
  listens to a connection only while it is idle: one that a transaction, a migration or better-auth
  holds is not listened to by the pool. The call on that connection fails with `502`, and the
  worker stays up.
- **One schema and one folder of migrations for the whole database**: `postgres-schema.ts` and
  `drizzle/`, since FRU-180. See _The database in Drizzle_ for how a migration is written, applied
  and held.
- **`setDestinations` is one transaction that holds the row of its site** (`for('update')`), and the
  row of each connector until it ends (`for('key share')`). SQLite checked, then wrote, with nothing
  between. A list is removed and written again, so two lists for one site must come one after the
  other.
- **A site and its destinations are one statement**, a `LEFT JOIN`, where SQLite reads the sites and
  then every destination. It is one exchange with the server for a request, and one moment of the
  database. `client` and `clientMap` order by position alone: read the numbers below before you add
  a column to that `ORDER BY`.
- **PGlite is the PostgreSQL of `node --test`, and it cannot show a race.** It has one connection, so
  a transaction holds every other call back. The CI job `postgres` runs the same cases on a server,
  and `test:postgres` fails when the address of that server is missing: a suite that is skipped
  proves nothing.
- **A request reads one site, never every site** (FRU-495). The routes of the widget read the site
  they name with `client(id)`, and the CORS of a page asks `servesOrigin(origin)` (index
  `sites_by_origin`, migration `0039`) for an origin that `ALLOWED_ORIGINS` does not hold. The
  console, `/session/*`, OAuth and `/pair` read no site to route. There is still no cache: see the
  numbers below before you add one.

### The reasons, and the measurements

- **What SQLite did without saying it.** One connection that does one thing at a time made a read
  followed by a write safe. `accounts-postgres.ts` writes each of those on purpose, and its header
  lists them: `ON CONFLICT … DO NOTHING` for `INSERT OR IGNORE`, an insert that names its conflict
  for a new account, one `INSERT … ON CONFLICT … DO UPDATE` for `addSite`, `IS DISTINCT FROM` for
  `IS NOT ?` with a null, one `UPDATE … RETURNING` for a link.
- **The race that only a server shows is planted.** An insert of an account that reads first and
  names no conflict is correct one call after the other. It passes every case on PGlite, and on a
  server test:`fails on a real server when the insert names no conflict` gets `23505`.
  test:`passes on PGlite with an insert that names no conflict` is the other half, kept so the sentence
  about PGlite stays measured.
- **So is the race of two lists.** Without the lock on the site, the second transaction removes the
  rows it saw, not the ones the first one wrote, and both write position 0.
  test:`fails on a real server with no lock on the site` gets `23505` from the key of the table, and
  test:`passes on PGlite with no lock on the site` is the other half.
- **The database never copied the one destination a site had.** Migration 7 of the SQLite file
  copies the three columns of `sites` into `site_destinations`. Migration 2 of the tool of before did
  the same, and no database was at migration 1 when it was written, so it moved nothing anywhere.
  The first migration of Drizzle makes the tables as they are after it, with no copy
  (gone-test:`gives a site the one destination it had before the list existed`): a database that
  ran migration 2 had its copy then, and is adopted as it is (FRU-180). The three columns stay in
  `sites`, unread: the two schemas have the same columns.
- **The driver is CommonJS in an ESM bundle.** esbuild keeps its `require('events')` as a dynamic
  require, which an ESM file does not have. Measured on the bundle against a server: without the
  `createRequire` banner of the build script, the first read answers `502`, and `/health` answers
  `200`. With it the worker applies its migration and answers. The `docker image` job boots the image
  on a database for that reason, and probes a read, not `/health`.
- **The bundle went from 739,751 to 951,408 bytes** with `pg` 8.23.1 and its six packages. PGlite is
  not in it: no shipped file may import it.
- **A restart of PostgreSQL stopped the worker** (FRU-187). Measured on a worker started with
  `node src/main.ts` on PostgreSQL 17: the backend of a `/session/pair` that waits in its
  transaction is ended with `pg_terminate_backend`. Before the fix the worker stopped with
  `Unhandled 'error' event` (`Connection terminated unexpectedly`, `pg/lib/client.js`), and the
  request got no answer. The pool of `pg-pool` 3.14 removes its listener from a connection when it
  hands it out, and puts it back when the connection is released. `postgres.ts` now adds one
  listener to each connection when the pool makes it. test:`answers an error for that request, stays
  up, and serves the next one` runs that worker in a process of its own: the defect stops a process.
- **An outage of the accounts is in the log now.** `handleRequest` answered `502` and wrote nothing,
  for SQLite too. That is how the missing banner looked like a database that was down.

### The sites are read on every request, and that was measured

**Until FRU-495**, `withSites` read every site on every request, `/feedback` included. The numbers of
FRU-495, which reads one site, are at the end of this section. On a file that is free. On a
database it is one exchange with the server. Measured on 2026-10-11, after a site got its list of
destinations (#134), on one machine, PostgreSQL 17 in a container reached through a published port.
Every site but the one that is read has two destinations. 500 calls after 50 to warm up, three runs,
and for each cell the middle value of the three: median and p95.

| Sites | `clientMap`, SQLite | `clientMap`, PostgreSQL | `GET /feedback`, SQLite | `GET /feedback`, PostgreSQL |
| ----- | ------------------- | ----------------------- | ----------------------- | --------------------------- |
| 1     | 0.013 ms, 0.017 ms  | 0.201 ms, 0.691 ms      | 0.054 ms, 0.074 ms      | 0.213 ms, 0.469 ms          |
| 100   | 0.322 ms, 0.427 ms  | 0.576 ms, 1.374 ms      | 0.380 ms, 1.205 ms      | 0.619 ms, 1.138 ms          |
| 1000  | 3.274 ms, 6.506 ms  | 4.018 ms, 7.710 ms      | 4.049 ms, 10.290 ms     | 5.489 ms, 9.563 ms          |

The read of a pin is on the memory store with a warm cache: the fastest read there is, so the
database is the largest share it can be.

**The list of destinations made this read three to five times dearer, on both databases.** Before
it, on 2026-10-10, `clientMap` for 1,000 sites was 0.8 ms on SQLite and 0.7 ms on PostgreSQL, and the
first version of this section said « about one millisecond ». Where the rest goes, measured:

- `clientOf` for 1,000 sites of two destinations is 0.93 ms, and 0.03 ms when they have none. 0.70 ms
  of it is `destinationId`: one SHA-256 for each destination, on each request.
- The statement, on the server, for 1,000 sites and 2,000 destinations: 0.7 ms, and 0.05 ms for the
  one table before. With the id of the site in its `ORDER BY` it is 1.5 ms, which is why `clientMap`
  orders by position alone.

**Decision: no cache in this slice.** The ticket offered a short cache, or a version in the `Kv`.
Neither was taken, for three reasons:

- What PostgreSQL adds is the difference between two columns: less than 1.5 ms for 1,000 sites, and
  0.25 ms for 100, on the same host. A read whose cache is cold calls a tracker, which is hundreds
  of times that.
- A cache changes what is observable. Today a site is served the moment it is added and refused the
  moment it is removed, and a test holds it on both databases. A short cache serves a removed site
  until it ends. A version in the `Kv` is exact only while the `Kv` is in the process: on two
  replicas it is a short cache again, and two replicas are what PostgreSQL is for.
- What grows with the number of sites is not the exchange. It is reading every site, and now naming
  every destination, to route one client: 3 to 5 ms for 1,000 sites, on SQLite too. The answer to
  that is to read one site by its id, and the origins for CORS apart. That is a change to
  `withSites`, not a cache, and no slice of FRU-139 has it.

**Not measured: a database on another host.** There the cost is the round trip of that network on
every request, and this decision must be measured again before such a deployment. The same holds
above a few thousand sites.

**FRU-495: one site by its id, and the origin of the page apart.** Measured on 2026-10-30, on one
machine, PostgreSQL 17 in a container reached through a published port, with the worker of
production (`server.ts`) and each of its statements counted. The instance holds 500 sites (Acme with
200 sites, 300 other workspaces with one each), then 10,500: 10,000 more sites in the other
workspaces. `GET /feedback` reads one page of a site of Acme with a warm cache; `POST /feedback`
writes one note on that site; `/console/me` is the owner of Acme. 60 calls after 10 to warm up, three
runs, and for each cell the middle value of the three: median and p95, in milliseconds, measured by
the client.

| Sites  | Route             | Before (every site) | After (one site) | Statements, before → after |
| ------ | ----------------- | ------------------- | ---------------- | -------------------------- |
| 500    | `GET /console/me` | 3.46, 5.07          | 3.10, 5.46       | 8 → 7                      |
| 500    | `GET /feedback`   | 2.24, 2.95          | 1.95, 3.60       | 5 → 6                      |
| 500    | `POST /feedback`  | 6.64, 8.81          | 5.49, 10.18      | 6 → 7                      |
| 10,500 | `GET /console/me` | 23.60, 30.65        | 3.05, 4.76       | 8 → 7                      |
| 10,500 | `GET /feedback`   | 23.61, 33.36        | 2.20, 4.26       | 5 → 6                      |
| 10,500 | `POST /feedback`  | 26.96, 44.32        | 5.72, 7.12       | 6 → 7                      |

- **The cost no longer grows with the instance.** Before, the first statement of every request
  answered every site: 500 or 10,500 rows. After, a route of the widget reads two rows at most: the
  site it names (`client`, one row a place), and one `id` when the origin of the page is not on
  `ALLOWED_ORIGINS` (`servesOrigin`, `LIMIT 1`). The console, `/session/*`, OAuth and `/pair` read
  no site to route.
- **One statement more on the widget, one less on the console.** The read of the site and the read
  of the origin are two statements, where the map was one. At 500 sites the difference is in the
  noise of the bench.
- **`servesOrigin` reads the index `sites_by_origin`** (migration `0039`): `Index Scan using
  sites_by_origin`, 0.05 ms at 10,500 sites. The unique key `(workspace_id, origin)` starts with the
  workspace, and PostgreSQL 17 does not use it for an origin alone.
- **What a request observes did not change.** A site is served the moment it is added, and refused
  the moment it is removed or its workspace suspended: the cases of `account-conformance.fixture.ts`
  on `clientMap`, unchanged, and the cases of `client` and `servesOrigin` beside them.
  test:`reads the one site a request of the widget names, and never the other sites of the instance (FRU-495)`
  counts the rows that the statements on `sites` answer.
- **A database that does not answer is now met first by the rate limit** on a route that reads no
  site (the console, an origin of `ALLOWED_ORIGINS`): `503 limiter-unavailable`, where it was
  `502 store-unavailable` from the map. A page of a site still gets `502 store-unavailable`.

## The sessions in PostgreSQL (FRU-142)

**Nothing changes for a worker that does not set `FRUITBACK_DATABASE_URL`**: a self-hoster with no
accounts keeps its session file and `node server.mjs pair`. This store is not a step towards
better-auth: it holds the session of the extension, and it stays.

### The rules, in short

- **With `FRUITBACK_DATABASE_URL` the sessions are in the database, and `FRUITBACK_SESSION_PATH` is
  refused beside it.** One source, as for the accounts. Ask `hasSessions(config)` and never
  `sessionPath`: a route that reads the field is off for a worker on a database.
- **`session-postgres.ts` has the tables, the columns and the digests of `session-sqlite.ts`**:
  `pairings` and `sessions` of `postgres-schema.ts`. `session-rows.ts` parses a row of either
  database.
- **A code is spent by one statement that reads what it changes.** Do not read `redeemed_at` in
  another statement, or in a subquery: the second of two calls then reads the code as it was.
- **A rotation and a log out hold the head of their chain, `for('update')`, before they read the
  token.** `holdChain` is the one place. A rotation is several statements, and none decides alone.
- **`pair` writes in the database, and `main.ts` closes the pool after a command.** Without that the
  command ends ten seconds after its answer.
- **A race is planted with `outcomeOnChangedStore`**, which makes the two calls overlap. Do not write
  a control that waits for the scheduler: see below.
- **A case that starts its second call while the first one is held orders them with a `Hold`**
  (`holdRows`, or `cases: { gated }`), never with a time. `reached` waits until the first call
  waits at the gate, and `release` opens it once the second call waits for the held one.

### The reasons, and the measurements

- **What `BEGIN IMMEDIATE` did without saying it.** The SQLite store has one writer at a time for
  the whole file. Here two refreshes are two connections, and with no lock both read « never
  rotated » and leave two live successors. The chain of a token never changes, so it is read first
  with no lock; the token is read again when the chain is held.
- **The three rules of the ticket are cases of the suite**, so SQLite, PGlite and a server run them:
  one session for one code, one live successor for one token refreshed twice, and the end of the
  chain when a token and its successor come together. Each has a store that loses the race, planted
  in `session-postgres.test.ts`: it passes on PGlite and fails on a server, on an assertion of the
  case. test:`fails on a real server with no lock on the chain` is one of the three.
- **The planted store of the code reads it in a subquery.** One call after the other it is correct.
  With two, the second `UPDATE` waits for the row, and reads the row again: but the subquery is read
  as it was when the statement started, so the code is still to spend.
- **A planted race does not wait for the scheduler.** The first control of this kind, for the
  accounts, passed in CI on one head and failed on the next, which changed one line of a document:
  nothing made the two calls overlap. `outcomeOnChangedStore` holds each new row for 0.3 s in a
  trigger, inside the transaction, and opens two connections before the case. That failure was not
  reproduced on a developer machine (25 runs of 25, then 12 of 12 with the server at half a CPU):
  the cause is read from the code, and CI is what says the fix holds.
- **A time is not an order (FRU-719).** The cases of FRU-149, FRU-238 and FRU-249 started the second
  call 100 ms after the first, and the trigger held the first for 0.3 s. The control of FRU-149 then
  passed on the store that loses the race, in CI (run 45688980102): the first call had committed
  before the second one read. Measured on a server of the CI image, with the event loop of the test
  stopped after the 100 ms: no failure in 15 runs up to 150 ms, then 5 failures in 20 runs from 200
  to 400 ms. With the gate: 35 runs of 35 from 0 to 400 ms, and 50 runs of 50 of the three suites.
  The gate is an advisory lock that a transaction of the test holds; the trigger waits for it, and
  `pg_locks` and `pg_blocking_pids` say who waits for whom. On PGlite there is one connection, so there is no gate.
- **No code and no token is in a row.** test:`holds no code and no token in clear, in any row of any
  table` reads every table of the schema after a code was spent, a session refreshed and one logged
  out. test:`finds a token that a row holds in clear` is its control.
- **`pair` ends.** test:`writes the digest of its code in the database, and ends` runs the command as
  a process against a server, with 8 seconds to end. Measured without the line that closes the pool:
  the process is killed at 8 seconds.
- **Whoever can write to the database can write a session**, as whoever could write the session file.
  `SECURITY.md` says it, with what the database holds.

## The extension asks, the console approves (FRU-238)

A person connects their own extension: it asks the worker for a request, opens the console at
`/connect/<request>`, the person approves there, and the extension claims its session. The pairing by
code stays, for the operator of an instance. `SECURITY.md` says what each half protects.

### The rules, in short

- **The Cloud pairs nothing by a code** (FRU-325). `pairsByCode` of `pair-page.ts` reads the host of
  `FRUITBACK_PUBLIC_URL`: at `api.fruitback.com`, the mint of the console, `GET /pair` and
  `POST /session/pair` answer `404`, and the `pair` command prints no code. The refresh of a session
  paired before is unchanged. The host is the one of `CLOUD_API_HOST` in the console, and a test reads
  both: the two must not drift. A flag would need one more variable in Dokploy for one host.

- **Two values, and only one is a secret.** `request` is public (it is in the address of the console);
  `claim` is the secret of the extension, and the one thing that opens a session. Both are stored as
  digests, in `connect_requests`. A route never takes the one for the other: `isRequestId` and
  `isClaim` read their own shape, and a value of another shape is not looked up.
- **A session of an account names no workspace.** Its row has `account_id` (its `subject`) and a NULL
  `workspace`; its access token has `scope: 'account'` and no `ws`. `identity.ts` reads a token with
  both as no session of an account, and ignores any other `scope`: a site signs its own tokens, and
  its `scope` is its own (raised in review). `session.ts` refuses to mint one, and `session-rows.ts` reads a row with both as no session.
- **Its workspace is read at each request, never carried.** `verifyForClient` lets it reach a client
  only through `policy.sessions.member`, which `routeFor` builds from `roleIn`. A policy with no
  `member` refuses it: a worker with no accounts, and `memberOf` of the pictures, which builds its own
  policy and must give one. `GET /session/sites` lists the memberships of the account at the call.
- **A route that writes for an extension calls `sessionStillValid`** (`session-check.ts`), or
  `sessionWrites` of `app.ts`, which builds its arguments: one read of the store, so a session that
  ended writes nothing, while a route that reads keeps the 10 minutes of its token (decided on
  2026-10-14, for FRU-255). Every access token names its chain in `sid` (`chainOf` of the store after
  a refresh, the digest of the first token otherwise); a token with no `sid` is refused there.
- **`POST /session/sites {workspace, origin}` adds a site from the popup** (FRU-255,
  `session-site-add.ts`): `sessionStillValid` first (a session that ended writes nothing, `401`), a
  session of an account, an extension's `Origin` or none, `manage-sites` read now, an https or loopback
  origin, always `members`, a site already there given back untouched (`200`), ten an hour per account
  in the `Kv` (`fruitback:add-site:<account>`). `GET /session/sites` says, for each workspace of an
  account, whether it may add a site there (`canAddSite`).
- **A note that a session of an account signs is such a write** (decided on 2026-10-14, after the
  independent review of #303): `postFeedback` calls `stillWrites` once per request, the batch and
  `?destination=` included, before anything is written. A note of a session paired for a workspace
  is not checked: its tokens predate `sid`. `POST /attachments` (FRU-331) asks `writerIn`, built on `sessionWrites`, which reads the
  membership and the session in one call. `verifyForClient` drops `account` and `chain` from a token
  that the key of a site verified: a site writes the claims it likes.
- **The refresh ends a session of an account whose account is gone or suspended** (`stillOfTheWorkspace`,
  through `accountActive`, FRU-281). A member removed from a workspace keeps the session: it reads that workspace no
  more, at the next call.
- **The store decides each rule in one statement that reads what it changes**: an answer is
  `UPDATE … WHERE outcome IS NULL`, a claim is `UPDATE … WHERE claimed_at IS NULL` with the session
  written in the same transaction, a wrong word counts and refuses in one `UPDATE`. The outcome and
  the expiry are read before, with no lock: neither goes back.
- **The account is read before the transaction of a claim, never in it.** The accounts are in the same
  database, and on PGlite, which has one connection, a read inside the transaction waits for it for
  ever. The first version did, and the route tests hung on PGlite while the store's own cases passed:
  their `open` read nothing.
- **The pace of the claims is in the `Kv`**, for one second less than the interval announced
  (`POLL_WINDOW_SECONDS`): an extension that polls on time, or a little early after a slow first
  poll, is not told to slow down (raised in review).
- **The pace is a key of the `Kv`** (`fruitback:connect-poll:<digest of the claim>`), so the
  replicas share it, as they share the rate limit. The limit of requests per address is a second key
  there, beside the limit of every route.
- **The routes of the console take the cookie and, for a change, the `Origin` of the console**, as
  `callerOf` of `console-api.ts`. An approval names the word and the account the screen showed.

### The reasons, and the measurements

- **Built on the pairing, not on the plugin of better-auth.** `device-authorization` ends in a session
  of better-auth; the extension needs its own, which rotates, with the reuse detection of FRU-61. The
  plugin stays in `REFUSED_PLUGINS`.
- **The cases of the store run on PGlite and on PostgreSQL 17, with a planted violation for each**
  (`connect-postgres.test.ts`, 16 cases, 22 violations). The races are planted twice: on PGlite by a
  store that reads, lets a turn go and writes; on a server by the real store with the claim read in a
  subquery, held by a trigger (`outcomeOnChangedStore`). test:`fails on a real server with a claim
  that is read apart from the statement that spends it`.
- **Two replicas are two pools on one database**: a request made on one, answered and claimed on the
  other, with one session for claims on both, and the pace shared through the `Kv` of the database
  (test:`makes a request on one replica, answers it on the other, and gives one session to claims on
  both`).
- **The guard of raw fragments counted `sql` and not `sql<number>`.** The browsers of « My account »
  select `min` and `max` of an instant, typed: `postgres-numbers.test.ts` now counts a typed fragment
  too, and `mapWith` of the column reads the driver's string as a number on both sides of 2^32.
- **The label of a browser is cleaned in two steps**: white space to one space first, then the
  controls and the marks of format. The other order glued « Firefox\non » into « Firefoxon ».

## better-auth, built and switched off (FRU-144)

The first slice of FRU-139 that adds better-auth. **It changes nothing a caller can observe**: no
route is new, and a worker without `FRUITBACK_AUTH_SECRET` loads nothing of the library. What is here
is its configuration, its tables and the guards, so the slice that signs a person in with it is small.

### The rules, in short

- **`FRUITBACK_AUTH_SECRET`, with `FRUITBACK_DATABASE_URL`, switches better-auth on.** The worker then
  builds one instance when it starts (`announceAuth`, from `server.ts`) and says so in its log.
  Without the secret, `authFor` answers `undefined`: nothing is loaded and nothing is opened. Ask
  `hasAuth(config)`, as you ask `hasAccounts(config)`.
- **Off, better-auth serves no route.** No path under `/console/auth/` answers anything but `404`,
  with or without a database: test:`answers 404 on every route of better-auth when it is off, with
  or without a database`. On, it serves the paths of `SERVED_PATHS` and no other (FRU-147: see _The
  console signs in with better-auth_). A worker whose database does not answer says `502` there, as
  on every route: the accounts are read before the dispatch.
- **`auth.ts` is the one file that names better-auth**, as types, and it loads the library when the
  instance is built, as `postgres.ts` does for its driver. A lint rule holds the import, for `kysely`
  too. test:`loads no file of better-auth for a worker that is refused, and answers 500 under
  /console/auth` holds the rest in a process of its own, and test:`keeps better-auth and the driver
  behind a dynamic import, so the image runs none of them at boot` holds it on the graph of the bundle.
- **It does not take the place of the session of the extension.** `session.ts` stays as it is: a
  token that rotates, and a replay that ends the chain. A session of better-auth is one token that
  does not rotate.
- **The `bearer` plugin is never in the configuration**, and `jwt` and `deviceAuthorization` are not
  either. `REFUSED_PLUGINS` in `auth.ts` gives each its reason, and `startAuth` refuses to build an
  instance that has one. With `bearer`, a session opens with its token in an `Authorization` header,
  which a script can send: test:`opens no session with the row of the session table, and the bearer
  plugin opens one with the token alone` keeps it measured, with and without the layer below.
- **The database keeps no usable secret of better-auth, even with `FRUITBACK_AUTH_SECRET` beside it**
  (FRU-181). The plugin `fruitback-at-rest` (`auth-at-rest.ts`) puts a layer between better-auth and
  its database adapter: `session.token` and `verification.identifier` are kept as their SHA-256,
  every value that reaches them, written or looked up, and the token columns and the password of
  `account` are written empty. `startAuth` refuses options without the plugin, and with a
  `secondaryStorage`, which keeps the tokens around the layer. **No key is added**, so there is no
  rotation to keep.
- **The worker keeps no token of GitHub or Google, so it can never act at a provider in the name of
  the person who signed in.** A feature that needs it is a decision first, with a key of its own
  beside `FRUITBACK_AUTH_SECRET`, and never `encryptOAuthTokens`, whose key is that secret. Nothing
  relies on those tokens today: the connector of Linear keeps its own, sealed with
  `FRUITBACK_SECRETS_KEY`, the GitHub App signs with its private key, and the old sign-in path
  reads the profile and keeps no token.
- **A session is named by its id, never by its token.** A row read back through the layer has the
  token its caller gave, and a row of a list has none. So `/revoke-session` and
  `/revoke-other-sessions` are in `DISABLED_PATHS` with `/get-access-token`, `/refresh-token` and
  `/account-info`: `404` to a request, and a call in the process throws (`closedPath`). « Sign out
  everywhere » is `/revoke-sessions`. A screen that ends one session of a list (FRU-104) ends it by
  its id, with a route of the worker.
- **A plugin that writes a secret in `verification.value` is measured before it is added.** The
  layer digests the identifier, not the value. `email-otp` keeps its code in the value, and the
  state of OAuth kept its PKCE verifier there, which is why it is in a cookie
  (`storeStateStrategy: 'cookie'`). Each new way to sign in joins the sweep of
  test:`keeps no state of a sign-in with a provider, and no token of the provider, in any row`.
- **The adapter is read before a version of better-auth is trusted.** The layer knows the members of
  the adapter of 1.7.7 (`ADAPTER_MEMBERS`) and refuses an adapter with another one, which could read
  or write a row around it: test:`knows every member of the adapter that better-auth builds, and no
  other`.
- **One tool migrates the database, and it is Drizzle** (FRU-180, section below). The tables of
  better-auth are written in `auth-schema.ts`, in Drizzle: the tables that better-auth compiles for
  the options of `auth.ts`, and two constraints more: `UNIQUE ("organizationId", "userId")` on
  `member`, and `UNIQUE ("providerId", "accountId")` on `account` (FRU-146). `drizzle-kit generate` writes their migration with the tables of the worker. `auth
  migrate` and `runMigrations()` never run on a database of the worker. **A plugin, a field or a
  version of better-auth that changes its schema is a change of `auth-schema.ts` and a migration
  that `drizzle-kit` generates**: the tests of the schema say what is missing.
- **better-auth keeps its own adapter, Kysely, on the pool of `postgres.ts`.** It does not read the
  schema of Drizzle, and it does not need to: it reads the database. `getMigrations` and the probe of
  `startAuth` work with this adapter only (read: concepts/database), and they are the guards of this
  section. The layer of FRU-181 sits on that adapter. Changing it for the adapter of Drizzle is a
  question of FRU-182, on the weight of better-auth, and FRU-180 does not answer it.
- **`RIGHTS` of `accounts.ts` stays the one table of who may do what.** `auth-roles.ts` asks `can` for
  each role and each action and writes the answer for the organization plugin. `IMPLIED` says what
  an action gives in the words of the plugin: `manage-members` invites and removes,
  `manage-workspace` renames, `delete-workspace` deletes. An action with no line there does not
  compile, and `roleStatements` refuses it at run time. The routes of the worker go on calling `can`.
  `read-members` (FRU-149) gives nothing in the plugin, which asks no permission to list the members:
  the route of the worker asks `can` for it.
- **The limit of the worker is the only one, and better-auth reads no address.** Its own limit is
  off (`rateLimit.enabled: false`) and it tracks no address (`disableIpTracking`). The worker counts
  above the dispatch, for every route, with the address that `resolveClientIp` read.
- **No `BETTER_AUTH_…` variable in the environment of a worker that has better-auth on.** better-auth
  reads them by itself, over its options. `readConfig` refuses the prefix, and names the variable
  without its value.
- **The options that close something are written in `authOptions`, even when they are the default.**
  The cookie is `__Secure-fruitback.session_token`: `HttpOnly`, `Secure`, `SameSite=Strict`,
  `Path=/console`. One trusted origin, the console. No cookie cache, no password, no telemetry.
- **An id of better-auth has the shape of every id of the worker.** `authId`: `acc_` for a `user` and
  `ws_` for an `organization`, which are the ids the worker already gives, then `ses_`, `lgn_`
  (`account`), `ver_`, `mem_` and `inv_`. A table with no prefix throws.
- **better-auth is pinned to one exact version in the catalog**, like `pg`. A test refuses a range.
  Read the documentation of that version again before you change an option: do not trust this page,
  or a ticket, for the name of one.

### The reasons, and the measurements

Read on 2026-10-11 in the documentation of better-auth 1.7.7, the `latest` of npm that day:
installation, basic-usage, concepts/api, concepts/cli, concepts/cookies, concepts/database,
concepts/rate-limit, concepts/session-management, adapters/postgresql, plugins/organization,
plugins/bearer, reference/options, reference/security, reference/telemetry and guides/optimizing-for-performance. Each fact below says
whether it was read there, read in the source of the package, or measured.

- **Why it is built when the server starts, while it serves nothing.** `/health` reads no database
  and no library, so a bundle that cannot load better-auth is green there. That is how the bundle
  without its `createRequire` banner answered `200` on `/health` and `502` on every read (FRU-141).
  Built at the first sign-in, a bundle or a schema that is wrong would show there, to a person. So
  a worker that has the secret builds it at boot and writes one line: « better-auth is ready, under
  /console/auth », or why it did not start. `/health` does not wait for it.
- **better-auth reads the schema of the database while it starts** (measured, with
  `NODE_ENV=production` too; reference/options says « outside production », concepts/database says
  « including in production »). On an empty database it writes « Database schema mismatch » in the
  log before any request. So `authFor` applies the migrations of the worker first, and builds
  nothing when they fail: test:`loads nothing of better-auth while the database of a worker that has
  it on does not answer`.
- **A context that is built is not an instance that is ready** (measured). On a schema that is wrong,
  better-auth builds its context all the same. It is the first request that is rejected, and every
  one after it: `auth.handler` rejects with `SCHEMA_MISMATCH`, it does not answer `500`. So
  `startAuth` asks the instance for `/ok`, in the process and through no socket, before it answers,
  and the line of the boot then says what is missing in place of « ready ». The message of
  better-auth ends with « Run `npx auth migrate` », which is the one thing not to do on a database
  of the worker: the worker writes its own words. test:`refuses to call better-auth ready on a
  schema that lost a column, and names the column` holds it. **The mount catches that rejection**
  (FRU-147), and answers `502` with the reason in the log: test:`answers 502, and says why in its
  log, when better-auth rejects`.
- **A pool of `pg` is what better-auth takes** (read: adapters/postgresql). `postgres.ts` hands over
  the pool of the process, `PgDatabase.pool()`, and nothing else may take it. The tests on PGlite
  give better-auth a pool made of the instance of the case, in `postgres.fixture.ts`: one client out
  at a time, because PGlite is one connection. On a real server they use the pool that ships.
- **What `getMigrations` reports, and what it does not** (measured). It reports a table and a column
  that are missing, and a required column that better-auth never fills. It writes in its log a
  column of another type and a required column that takes a null: the tests read that log. **It reports no index of one column, no foreign key and no unique constraint that an existing table lost.** So
  test:`makes the tables that the migration of better-auth itself makes, and two constraints more`
  compares the catalogue of PostgreSQL after the migrations of the worker with the catalogue after
  better-auth's own migration, on a second empty database, and
  test:`finds an index, a cascade and a unique constraint that the migration lost` is its control.
- **The address of the caller.** The framing said that better-auth reads the left of
  `X-Forwarded-For`. Measured on 1.7.7, and read in `@better-auth/core/dist/utils/ip.mjs`: with no
  `trustedProxies`, it takes a header that holds **one** value as the caller wrote it, and refuses a
  header that holds several. Behind Traefik, which replaces the header, that is the true address.
  With no proxy, which is what `docker-compose.yml` runs, it is whatever the caller wrote. Behind a proxy that appends, every caller who sends the header has no address, and its limit then counts them all in one bucket (read in `api/rate-limiter/index.mjs`). `TRUSTED_PROXY_HOPS` says none of this to better-auth, and `trustedProxies`
  is a list of addresses and not a count. Two limits with two readings of the address are two
  answers to « who is this caller »: its limit is off. The address in a row of `session` comes from
  the same reading, so none is kept. test:`takes a lone X-Forwarded-For as the caller wrote it, and
  refuses a chain, when it tracks addresses` keeps the reason measured. A slice that wants the address
  in the `session` table gives better-auth the one that `resolveClientIp` read, in one header that
  the worker writes over anything the caller sent, and names that header in `ipAddressHeaders`.
- **The variables better-auth reads by itself** (read in the source, and measured).
  `BETTER_AUTH_TRUSTED_ORIGINS` is added to the trusted origins: with it set to another origin, a
  request that has the cookie and comes from that origin is answered. `BETTER_AUTH_SECRETS` takes
  the place of the `secret` option. `BETTER_AUTH_TELEMETRY` turns the telemetry on over
  `telemetry.enabled: false`, when `BETTER_AUTH_TELEMETRY_ENDPOINT` names where to send it: 1.7.7
  has no address of its own to send to. `BETTER_AUTH_URL` and `BETTER_AUTH_SECRET` are read only
  when the option is absent, and the worker always writes both. The refusal is on the prefix, so a
  variable that a later version adds is refused too.
  test:`takes an origin and a secret from the environment over its options, when the worker lets one
  in` keeps the first two measured.
- **`FRUITBACK_PUBLIC_URL` has no path when better-auth is on.** better-auth takes a path in its
  address as the path its routes are under, in place of `basePath` (read in `utils/url.mjs`). The
  worker refuses such an address at boot and gives better-auth the origin.
- **A request that has the cookie is refused from another origin, and with no `Origin`** (measured:
  `403` both times). `demo.fruitback.com` is the same site as the worker, so `SameSite` does not keep
  it out: the check of the origin does. This is true of the routes of better-auth. The routes of the
  worker under `/console/` read the cookie since FRU-147, and refuse the same two requests when they
  change something.
- **Some lines of better-auth do not go through the logger of the options.** The refusal of an
  origin is written twice: once by the logger the worker gives, as a `[fruitback]` line, and once by
  a logger of the library, with colours (measured). No such line held a secret or an address.
- **better-auth reads every schema of its database** (measured, in CI and on a local server).
  Kysely's `getTables`, which `getMigrations` and the schema check at boot both call, lists the
  tables of all the schemas, then reads each one. The tests of the accounts and the sessions give
  each case a schema in one database, and drop it at the end: a schema dropped between the two reads
  failed a case of better-auth with `schema "t_…" does not exist`, two runs out of three with four
  test files at once. So each case of better-auth on a real server has a database of its own
  (`ownDatabaseUrl` in `auth.fixture.ts`). In production the database of a worker is its own, and
  what this costs there is the time to read every schema of it.
- **Two tables are named after a session, and they are not the same thing.** `sessions` (FRU-142)
  holds the sessions of the extension: digests, a chain, a rotation. `session` (better-auth) will
  hold the sessions of the console, as digests too (FRU-181), and it is empty. A query, a backup
  check or a purge that names one must not mean the other.
- **better-auth 1.7.7 cannot keep a digest of a session token by itself** (read in the types, in the
  source of the package and in reference/options). Its `session` option has `expiresIn`,
  `updateAge`, `disableSessionRefresh`, `deferSessionRefresh`, `storeSessionInDatabase`,
  `preserveSessionInDatabase`, `cookieCache` and `freshAge`, and `findSession` asks the table for
  the row whose `token` is the value of the cookie. The cookie is that value, a dot, and its
  HMAC-SHA256 with the secret (read in `better-call`). So a row and the secret were a cookie:
  test:`opened a session with the token of the table and the secret, before the layer`.
- **Why a layer in front of the adapter, and the options it was weighed against** (FRU-181, the
  report is in the ticket). A hook `databaseHooks.session.create.before` that digests the token puts
  the digest in the cookie too: better-auth signs the token of the row it created.
  `secondaryStorage` keys the sessions by their token in the clear. `encryptOAuthTokens` takes its
  key from the secret. `verification.storeIdentifier: 'hashed'` digests the identifier, then looks
  the identifier up as it was given when the digest finds nothing (read in `db/internal-adapter.mjs`;
  measured: the digest of a copy, presented as the identifier, finds its row). It is kept as a first
  layer, and the layer digests that digest again, so that second lookup finds nothing. A plugin of
  Kysely that rewrites the SQL would tie this to Kysely. The adapter is the one interface every
  adapter of better-auth implements, Kysely today or Drizzle (FRU-180), and the schema does not
  change: the digest is in the same `text UNIQUE` column, and a lookup is a read of its index.
- **The layer wraps the adapter in place**, in the `init` of its plugin. better-auth keeps the check
  of the schema of an adapter in a `WeakMap` of that very object (read in
  `@better-auth/core/dist/db/schema-check.mjs`): another object would lose it, and `startAuth` would
  call an instance ready on a schema that is wrong. A transaction gives its calls an adapter of its
  own, and the layer wraps that one too.
- **Why a closed path also throws in the process.** `disabledPaths` closes a route to a request, not
  to `auth.api`. Called in the process, `revokeOtherSessions` read a list with no token, asked for
  each by none, and better-auth took the refusal of the layer for « no such session »: it answered
  `{ status: true }` and ended nothing (measured). A hook of the plugin throws before the endpoint
  runs: test:`throws on a call in the process to a route that names a session by its token, and ends
  nothing`.
- **The tables have the names better-auth gives them**: `user`, `session`, `account`,
  `verification`, `organization`, `member`, `invitation`. They are made in every database of a
  worker, with better-auth on or off, because the database has one list of migrations. Names that
  plain are taken in a database that another application shares: the migration then fails, and
  every read of the accounts answers `502`. The database of a worker is its own, or its schema is
  (`FRUITBACK_DATABASE_SCHEMA`, FRU-219): better-auth reads the search path of its connection
  (read: adapters/postgresql), and the worker sets it.
- **The organization plugin is in the configuration for its tables and its roles.** `getMigrations`
  reads the schema from the plugins, and `member` is a table of that plugin. None of its routes was
  served in this slice. What a guest reads through them, and two roles on one member, are FRU-149,
  below: the constraint on `member` closes only the second row for one person.
- **What was left to the slice that serves a route** (FRU-147 decided each one, below): how long a
  session lasts, which ways to sign in, how two providers that prove one address are linked, and
  whether the `session` table keeps an address.
- **The generated DDL has no unique constraint on `account ("providerId", "accountId")` either.**
  The `logins` table of the worker had that pair as its primary key. FRU-146 moved the rows there
  and added the constraint: see _The accounts in the tables of better-auth_.

### The bundle, and what it costs a worker that has better-auth off

Measured on 2026-10-11, on the commit this slice starts from (the head of FRU-142) and on this one,
two runs of seven boots each:

|                                      | Before        | After         |
| ------------------------------------ | ------------- | ------------- |
| `dist/server.mjs`, bytes             | 959,289       | 3,711,008     |
| the same, gzip                       | 178,187       | 622,017       |
| files in the bundle                  | 162           | 802           |
| packages in the bundle               | 15            | 32            |
| bytes the process evaluates at boot  | 763,922       | 779,458       |
| boot to « listening », median        | 99–108 ms     | 121–139 ms    |
| resident memory after `/health`, KiB | 75,952–76,080 | 87,584–87,728 |

- **The 17 new packages are 2,659,947 bytes**: `zod` 4.6.5 (827,181), `kysely` (602,844),
  `better-auth` (602,191), `@better-auth/core` (315,706), `jose` (92,785), and twelve small ones.
- **Nothing of them runs for a worker that has better-auth off.** The file is larger all the same:
  Node reads and parses it, which is the 13 to 31 ms and the 11.6 MiB of the last two rows (Node
  25.8.1, one machine, `FRUITBACK_STORE=sqlite`, no accounts).
- **`zod` is in the bundle twice.** The worker uses 4.3.6, which the catalog pins with a tilde, and
  better-auth asks for `^4.5.4`. Aligning the catalog takes the second copy out, 513,751 bytes. It is not done here:
  `packages/shared` and the widget bundle use the same entry of the catalog.
- **Not tried: `better-auth/minimal`**, which leaves Kysely out for a deployment that brings its own adapter (read: guides/optimizing-for-performance). The worker gives better-auth a pool, and that path needs Kysely.
- **The scan of the image sees none of the 32 packages.** [image.md](image.md) says what is open.

## The database in Drizzle (FRU-180)

The PostgreSQL database of a worker is described once, in Drizzle, and `drizzle-kit` writes its
migrations: the tables of the worker and the seven tables of better-auth, in one journal. **One tool
migrates the database, and the tool of before is gone**: `postgres-migrations.ts`, `migrate` of
`postgres.ts` and their tests. A database that it made is adopted, and nothing in it is run again.
**Nothing changes for what a worker answers**: the two conformance suites pass on SQLite, on PGlite
and on a server, with no change to a case.

**SQLite is not in Drizzle**: `sqlite.ts`, `accounts-sqlite.ts` (a test fixture since FRU-150) and
`session-sqlite.ts` stay as they are, with their own migrations. Mathieu decided on 2026-10-11 that a worker always has PostgreSQL;
the stores on SQLite and on files go with FRU-184, after the storage of the production moves to
PostgreSQL. Porting them to Drizzle first would be work on code that leaves.

### The rules, in short

- **`postgres-schema.ts` and `auth-schema.ts` are the source, and `drizzle/` is generated from
  them.** `drizzle.config.ts` names both. Change a table there, run
  `pnpm --filter @fruitback/worker db:generate`, and commit what it writes. Never write a migration
  by hand, and never edit one that has shipped: add one. **One case only adds statements to a
  generated file, before its first merge: rows that must move before a table goes.** `drizzle-kit`
  writes no copy of rows. `0002_accounts_in_better_auth` is that case, and its header says which
  statements are not generated.
- **A constraint has the name that PostgreSQL gives it**: `<table>_pkey`, `<table>_<column>_key`,
  `<table>_<column>_fkey`. So a constraint of one column is written in the third argument of
  `pgTable`, with its name, and never on its column, where Drizzle names it in its own way. A database
  that the tool of before made has these names, and a later migration that drops one must find it.
- **A property of the schema has the name of its column** (`created_at`). `account-rows.ts` and
  `session-rows.ts` parse a row of either database, so a row of PostgreSQL has the keys of a row of
  SQLite.
- **A pull request that is rebased after another one merged a migration generates its own again.**
  Remove its SQL file, its snapshot and its entry, then run `db:generate`. Do not merge the journal
  by hand: see the first defect below.
- **Drizzle is named by the files of the database only**: `postgres-schema.ts`, `auth-schema.ts`,
  `postgres-migrate.ts`, `accounts-postgres.ts`, `session-postgres.ts`, `attachments-postgres.ts` and `notes-postgres.ts`,
  and `postgres.ts` as types. No file that every worker loads imports one of them: `app.ts` takes a store, and `auth.ts`
  takes `migrated`, from `postgres-stores.ts`, which loads them at their first call. A lint rule
  holds both. (A test held the rest for a worker with no database, which refuses to start since
  FRU-225.)
- **The worker applies the migrations at its first call to the database**, with `migrate` of
  `postgres-migrate.ts`. No command applies them, and `drizzle-kit migrate` is never run on a
  database of the worker: the image has no `npx` and no `drizzle-kit`.
- **`migrate` of Drizzle is never called alone.** `postgres-migrate.ts` holds a lock around it,
  adopts a database of the tool of before, and refuses first what Drizzle would skip or would not
  see. Read the three defects below before you change that file.
- **A database that the tool of before made is adopted, once, and nothing in it runs again.** Its
  `schema_migrations` must hold the four migrations of `HOME_MADE`, in order: the worker then writes
  the row of `0000_baseline` in the journal of Drizzle, as Drizzle writes it, and Drizzle applies
  what comes after. `schema_migrations` stays. A database left at an earlier migration of that tool,
  or whose list was edited, is refused before any write, with what to do. **The baseline is never
  edited**, as no migration is: the adoption writes its digest.
- **The adoption first compares the tables of the database with the ones that the baseline makes**
  (FRU-189): `BASELINE_CATALOGUE` of `postgres-baseline-catalogue.ts`, never edited. A column, a
  constraint or an index that is gone, changed or added by hand is refused before any write, and
  the message names the first line of each kind. The operator changes the database until it is what
  the image of before made, and starts the worker again. A table that the baseline does not make is
  left alone.
- **The role of `FRUITBACK_DATABASE_URL` has `CREATE` on the schema of the worker**, as the tool of
  before needed (FRU-219; FRU-181 asked for `CREATE` on the database, for Drizzle's own `migrate`).
  A role without it is refused at the first call, with what to grant.
- **The tables are in one schema, `public` unless `FRUITBACK_DATABASE_SCHEMA` names another, and
  the worker sets the search path of each connection to it** (FRU-219). The tool of before made its
  tables wherever the search path said; the address, the role and the database now have no say.
- **A store reads a `BIGINT` through the schema, never with a raw statement.** Through the schema it
  is a number. In the answer of a raw statement it is a string, and `account-rows.ts` reads a string
  as no instant: 1970, with no error. `postgres-numbers.test.ts` holds each of them.
- **A transaction is the one of `postgres.ts`, never `db.transaction` of Drizzle on the pool.** A
  store takes `database.transaction`, which gives it Drizzle on one connection.
- **The words of an error of Drizzle reach no log.** They quote the statement and its values: an
  address, a digest. `causeOfQueryError` takes the error of the driver out, and `postgres.ts` reports
  only that one.
- **A store gives Drizzle no `undefined`, and no limit that is not a positive integer** (FRU-187).
  Drizzle writes no `NULL` for `undefined`: in `.set()` it leaves the column out, and the row keeps
  its value; in a fragment of `sql` it leaves the value out of the text. It also leaves out a
  `LIMIT` that is negative or `NaN`, and the statement answers every row. No caller passes such a
  value, and the types forbid it. `accounts-postgres.ts` refuses them with a `TypeError` that names
  the value: test:`refuses undefined in place of a value it writes, and changes no row`,
  test:`refuses a limit of due deliveries that is not a positive integer, where Drizzle drops the
  LIMIT`.
- **A write that must say whether it changed a row returns that row** (`returning`), and the store
  counts what comes back. The two drivers do not count the rows of a statement in the same way.
- **The tables are in `public`, and so is the journal** (`__drizzle_migrations`). A test that needs
  an empty database on a server makes a database (`createRealDatabase`, `ownDatabase`), not a schema.
- **The database of a case is dropped when its connections have ended, not while they end**
  (FRU-196). `pool.end()` of pg-pool 3.14 answers when it has asked its clients to end, and the
  server still holds their backends for a moment (0.2 to 1 ms, measured on 17.11). The fixture sent
  `DROP DATABASE … WITH (FORCE)` at once: the server ended such a backend, and its client read
  « terminating connection due to administrator command ». A pool of `postgres.ts` writes one line
  for it; a pool of `pg` with no listener throws it, and `node:test` fails the test whose
  `afterEach` runs (`postgres-numbers.test.ts`, twice in CI on 2026-10-12). `drop` of `ownDatabase`
  now waits until `pg_stat_activity` lists no client on the database, two seconds at most, and
  `FORCE` stays for a process that a test killed. test:`ends no connection of a pool that has just
  ended` holds it, and test:`ended one when it did not wait, which is what failed a test in CI` is its
  control.
- **`drizzle/` is not formatted.** `drizzle-kit` writes it again at the next `generate`, in its own
  form: the `format` scripts of the worker and the pre-commit hook leave the folder out.

### The reasons, and the measurements

Read on drizzle-orm 0.45.4 and drizzle-kit 0.31.11, the versions of the catalogue, on 2026-10-11.

- **The first defect: a migration dated before the last one applied is skipped, in silence.**
  `migrate` (`pg-core/dialect.js`) reads one row of its journal, the latest, and applies the entries
  whose date is after it. test:`is skipped in silence by Drizzle alone: no error, and no table` is
  that defect, measured. Continuous integration starts from an empty database, applies every entry,
  and sees nothing. Three things hold it here:
  - `postgres-journal.test.ts` refuses the folder before the merge: the dates only go up
    (test:`refuses a migration dated before the one before it: the one a rebase leaves behind`), and
    against the base of the pull request the migrations of the base are first and unchanged
    (test:`refuses a migration of the base that was edited`). The jobs `test-part` give it `HEAD^1`, with
    a checkout of two commits: for a pull request that is the head of the base.
  - `postgres-migrate.ts` refuses the folder when the worker starts: it reads every row before
    Drizzle does (test:`is refused, and named`). The worker then answers `502` and says which
    migration, where it would have run with a column that is not there.
  - The 1.0 of Drizzle chooses the migrations by their name, and not by their date (read on
    `1.0.0-rc.4`, `migrator.utils.js`). It is not a stable version yet.
- **The second defect: no lock.** Two processes that start together on an empty database both read
  « nothing applied ». `migrate` of `postgres-migrate.ts` takes an advisory lock of the session on one
  connection, and Drizzle works on that connection (`alone` of `Database`): the journal is made
  inside the lock too. test:`applies each migration once` starts two Node processes, and the first
  migration sleeps so the second arrives inside it. test:`fails for one of the two when nothing holds
  the lock` is its control: the same two processes, with the line of the lock removed.
- **The third defect: the digest is written and never read.** Drizzle keeps a SHA-256 of each SQL
  file, and a migration that was edited after it shipped is not run again on a database that has
  it. test:`refuses a folder in which a migration that shipped was edited` holds the check that
  compares them. The tool of before refused the same thing by the name of the migration.
- **A run of migrations is one transaction**, where the tool of before gave each migration its own.
  test:`leaves nothing of a run that fails, and keeps what the run before applied`. A database that
  holds more migrations than the build is left alone, as before: that is a roll back, and
  test:`leaves a database alone that holds more migrations than the build` holds it.
- **`migrate` of Drizzle needs `CREATE` on the database, so the worker no longer calls it**
  (FRU-219). It sends `CREATE SCHEMA IF NOT EXISTS "public"` before anything else, on every call,
  and PostgreSQL checks the privilege on the database before it looks for the schema. Measured on
  17.11 with a role that can make a table in `public`: « permission denied for database »
  (test:`can make a table in public, and is refused by PostgreSQL when Drizzle alone migrates`).
  FRU-181 refused such a role with what to grant. `postgres-migrate.ts` now applies the migrations
  itself and makes the schema only when it is not there: see « A schema of its own ».
- **Two migrations of one date are refused when the worker starts**, before anything is applied:
  test:`refuses a folder in which two migrations have one date, before it applies anything`. The
  journal guard refuses the same folder before a merge.
- **`drizzle-kit` ends with 0 when it fails.** Measured: `--out` with an absolute path is a folder it
  does not find, it prints the error, and ends well. The first form of the drift test passed for
  that reason, and its control is what showed it. So
  test:`are the same: drizzle-kit generate writes nothing` also reads that the tool said it compared,
  and test:`are told apart when a column of the schema has no migration` is the control. It runs
  `drizzle-kit` with the schema files of `drizzle.config.ts`, so the tables of better-auth are held
  too: test:`are told apart when a column of a table of better-auth has no migration`.
- **The transaction of Drizzle gives a broken connection back to the pool.** Read in
  `node-postgres/session.js`: when the `ROLLBACK` fails, its error replaces the first one, and the
  connection is released as a good one. `postgres.ts` keeps its own `BEGIN`, `COMMIT` and `ROLLBACK`,
  and closes a connection that could not roll back.
- **Drizzle gives its own parsers of types to each statement**, so a parser on the pool is not read.
  That is why the `BIGINT` is a number by the schema.
  test:`answers a BIGINT of the schema as a number, on the driver that ships`.
- **What the parser that is gone changes, measured on a server** (raised in review). For each of the
  `BIGINT` columns (twenty then, sixteen since FRU-146, twenty since FRU-103, twenty-one since FRU-44, twenty-seven since FRU-218, twenty-eight since FRU-67, thirty since FRU-237, thirty-four since FRU-238, thirty-five since FRU-250, thirty-six since FRU-261, thirty-seven since FRU-280, thirty-eight since FRU-282, thirty-nine since FRU-331, forty since FRU-428), a pool built as `postgres.ts` built it before answers a number for a raw
  statement, the pool that ships answers a string for the same statement, and the schema answers
  the number: test:`answered a number for a raw statement, and now answers a string for it and a
  number through the schema`. No store sends a raw statement
  (test:`sends no raw statement from a store: a column is read through the schema, where it is a
  number`), and test:`reads an instant that is a string as no instant, and says 1970 with no error`
  is why that matters. Every column is read at 2^31, past 2^32 and at the last exact integer, and as
  `NULL`: test:`is the number that was written, in every column, at 2^31, past 2^32 and at the last
  exact integer`, test:`is null when the column holds no instant, and never 0`. The two stores are
  read at the same values: test:`reaches the console as the instant that was given, through the
  store of the accounts`, test:`decides a pairing and a session by their instants, on each side of
  2^32`.
- **better-auth reads no `BIGINT` of its tables on that pool, and a count is one.** Its seven tables
  have none (test:`knows the seventy BIGINT columns of the worker, and that better-auth has none`).
  `count(*)` is a `BIGINT` whatever the table: the pool now answers it as a string, and better-auth
  reads it as a number, through its adapter and the layer of FRU-181
  (test:`gives better-auth a count as a string, which better-auth reads as a number`).
- **A search path that is not `public` broke the migrations of `drizzle-kit`, in two ways**
  (raised in review, measured on 17.11). On an empty database the tables went in the first schema
  of the path, and the first foreign key failed: relation `public.…` does not exist. On a database
  that the tool of before made in that schema, there was no `public.schema_migrations` to adopt, and
  the first `CREATE TABLE` failed. FRU-181 refused such a path. Since FRU-219 the worker sets the
  path of each of its connections, so the one of the address has no effect:
  test:`has no effect: every connection of the worker is in its schema, and the tables go there`. A
  database that the tool of before made in another schema names that schema in
  `FRUITBACK_DATABASE_SCHEMA`, and is adopted there. A worker that finds its schema empty while
  such a database, not adopted yet, is in another schema refuses and names the variable, where it
  would have started with no account (raised in review):
  test:`is refused with the schema to name, and nothing is written in the empty one`. It looks only
  where the role may read: a `schema_migrations` of another application in a schema closed to it is
  left alone (test:`is enough: no right on public, none on the database, and the worker signs a
  person in` plants one).
- **The baseline makes the database that the tool of before made, to the last name.** One database
  made by the four migrations of that tool, as they shipped (`postgres-home-made.fixture.ts`, a copy
  compared word for word with `main` at e74be53), one made by the baseline: their catalogues are the
  same, line for line. That is 204 lines on PostgreSQL 17.11: each column with its place, type,
  default and « not null », each constraint with its name and its definition, each index.
  test:`makes the database that the tool of before made, to the last name` holds it on PGlite and on
  a server. Before the names were written in the schema, only the names of the constraints differed
  (`logins_provider_subject_pk` for `logins_pkey`, `accounts_email_unique` for `accounts_email_key`).
- **A database of before that was changed by hand is not adopted** (FRU-189). The adoption runs
  nothing: it writes that the baseline is applied, which is true only of the database that the
  baseline makes. Before, a database without `sites_workspace_id_origin_key` was adopted, and the
  stores count on that constraint. Now `postgres-migrate.ts` reads the catalogue of `public` (the
  lines of the comparison above) and compares it with `BASELINE_CATALOGUE`, which
  test:`is the catalogue that the baseline makes` holds to the baseline on PGlite and on a server.
  `postgres-adopt.test.ts` then changes a database of before by hand, one case for each line of
  its `CHANGES`: a column, an index or a constraint that is gone, a foreign key that deletes nothing
  any more, a type, a « not null », a column that was added, a table that is gone. Each is refused
  with its line named, and leaves no journal of Drizzle, the same catalogue and the same rows
  after the refusal. test:`is adopted once the database is again what the image of before made`.
  **The lines do not depend on the version of the server, and that was measured**: the baseline
  gives the same 204 lines on PostgreSQL 16.14, 17.11, 18.3 and PGlite, once the rows of
  `pg_constraint` for « not null » are left out. PostgreSQL 18 writes one for each such column (85
  for the baseline), and 17 writes none: with them a database on 18 was never adopted. A table
  that the baseline does not make is another application's: test:`leaves alone a table that the
  baseline does not make: it is adopted with it`.
- **Why the baseline is marked and not run on a database of before.** Drizzle alone runs it, and
  fails on the first `CREATE TABLE`: test:`fails on its first CREATE TABLE when Drizzle alone meets
  it, and writes no row of its journal` is the control of the adoption. Rows cannot be replayed into
  new tables without a copy, and a copy is a second way to lose them. The two catalogues are the same,
  so the database has what the baseline makes: the row of the journal is the one thing missing.
  test:`is adopted: nothing is run again, every row stays, and the stores read them` plants rows in
  the eighteen tables, compares a digest of each table before and after, and reads them through the
  two stores: a sign-in finds its account, a site its destination, a refresh token rotates.
- **An empty journal of Drizzle does not stop the adoption.** Drizzle makes its journal before its
  transaction, so a `drizzle-kit migrate` that somebody ran by hand on a database of before failed on
  the first `CREATE TABLE` and left the journal, empty. An empty journal says that Drizzle applied
  nothing: test:`is adopted all the same after Drizzle alone met it, and left its journal empty`.
- **Why `schema_migrations` stays.** An image of before reads it, and finds its four migrations
  applied: a roll back by digest still finds its database. Measured once on this machine with the
  worker of `main` e74be53 itself, not with the copy: it made the database (`pair`), the bundle of
  this branch adopted it (`pair`, one row in the journal, the catalogue unchanged), and the worker of
  e74be53 ran `pair` on it again.
- **Why a database left at migration 2 or 3 of the tool of before is refused, and not adopted.**
  On `main`, migration 2 was the last one for 40 minutes (FRU-141 to FRU-142, 2026-10-11) and
  migration 3 for 7 (FRU-142 to FRU-144), and the repository knows no database of the production
  (FRU-183 asks Mathieu to confirm it). Adopting them would keep the SQL of the tool of before in the
  worker. The message says what to do: start an image from FRU-144 to
  before Drizzle on it once, then this one. test:`refuses a database that the tool of before left at
  an earlier migration, and writes nothing`.
- **The migrations of `drizzle-kit` name `public` in every foreign key.** A case of a test does not
  have a schema of its own, as it had (a worker can: FRU-219). On a server it has a database. PGlite has one database: a
  case empties `public`, so a process holds one PGlite database at a time.
- **The migrations are files beside the bundle.** `migrationsFolder` finds `drizzle/` beside
  `server.mjs` in the image, and beside `src/` and `dist/` in the repository. The Dockerfile copies
  the folder, and the job `docker image` counts the rows of the journal against it.
- **The bundle went from 3,724,344 to 4,041,092 bytes** (+316,748, +8.5 %; gzip 619,850 to 669,989)
  with drizzle-orm 0.45.4, which has no dependency of its own. Measured with
  `pnpm --filter @fruitback/worker build` on `main` dcc96f2 and on this branch. On the base of before
  better-auth it was 959,289 to 1,262,730. `drizzle-kit` is a development dependency, and is not in
  the bundle.
- **A statement is no longer SQL that can be read as it is sent.** That is the cost of this section,
  and the ticket says who chose it. The locks of the two stores are `for('update')` and
  `for('key share')`. The page of Drizzle on `select` does not document them: they are read in its
  types, and the planted races hold them, which pass on PGlite and fail on a server.
- **Not measured: Node 26 on a developer machine.** The measurements of this section ran on Node 25.8
  and on the runners of CI, which have the version of `.nvmrc`.

## The database of development (FRU-223)

- **`FRUITBACK_DEV_DATABASE=pglite` gives a worker the database that its own process made**, in
  place of the one of `FRUITBACK_DATABASE_URL`. `pnpm dev` and the E2E suite run that way:
  [dev-loop.md](dev-loop.md) says what the worker of development is.
- **It is refused under `NODE_ENV=production`, by name, and never ignored**, as
  `FRUITBACK_STORE=memory` is (test:`is refused in production, by its name, whatever else is set`).
  It is refused beside `FRUITBACK_DATABASE_URL` too: one database, named once.
- **`postgres.ts` holds the switch and loads nothing for it.** `databaseUrlOf` answers
  `DEV_DATABASE_URL`, an address whose host no DNS answers, and `provideDevDatabase` gives the
  process its database under that address. Only `dev-worker.fixture.ts` calls it. A process that
  has the switch and no database opens no connection
  (test:`opens no connection in a process that has the switch and no database`).
- **The switch takes `FRUITBACK_DATABASE_SCHEMA` as any database does** (FRU-219): the PGlite is
  made in that schema, and `public` holds nothing
  (test:`keeps its tables, its workspace and its notes in a schema of its own when one is named
  (FRU-219)`).
- **`migrate-to-postgres` does not read the switch.** It copies files into a server, and takes
  `FRUITBACK_DATABASE_URL` alone.

## A visitor with no account (FRU-224)

- **A visitor leaves a note with no account on a site that everyone reads.** Mathieu, 2026-10-13:
  an account is always possible for whoever administers, and is not needed to leave a note. The
  code did it already. `visitor.test.ts` now holds the whole path on a worker whose sites come from
  the console: the tests that did ran on `FRUITBACK_CLIENTS`, which is going (FRU-184).
  `e2e/visitor.spec.ts` holds it in a browser, where CORS is what stops a page of another origin.
- **Played backwards.** With the origin of the site not checked (`resolveClient`), one test of
  `visitor.test.ts` fails. With the visibility not read (`clientOf`), two fail.
- **Two checks refuse an origin, and the test names both.** An origin that is no site of the worker
  is refused before the site is looked for (`origin-not-allowed`). The origin of another site, of
  any workspace, is refused for this site (`origin-not-allowed-for-client`).
- **Measured then, decided since: a site for members took a note that had no session.** The
  visibility is the rule of the reads. FRU-330 made the writes a setting of such a site: see « Who
  can leave a note » below.
- **The token signed by the site: a key for each site** (FRU-706), « Signed by your site ». See « A
  visitor the site signs » below. `docs/modes.md` says what holds for a host.

## A visitor known by the key of their browser (FRU-700)

### The rules, in short

- **A key of the browser, made by the widget, and a digest of it in the index.** The widget sends the
  key in `X-Fruitback-Visitor` (`visitor-key.ts`). `visitorDigestOf` turns it into a SHA-256 of the
  site and the key, which `record` writes in `note_index.author_visitor` for a note of a visitor only
  (`authorOf`). The key itself is kept nowhere on the worker. Decision of the orchestrator for
  FRU-699, 2026-11-25: the key by default, a confirmed address later (FRU-705).
- **`NoteIndex.authors` names a visitor `visitor:<digest>`** (`visitorAuthor`), beside the account
  of a member. So the routes that compare an author with the reader compare one string, whoever
  wrote the note: one path, not a second one for visitors.
- **`notesOfReader` asks `readerOf`**: the account of a session of the workspace, or else the digest
  of the key for this site. A session wins over a key sent with it. It answers `by: 'account'` or
  `by: 'browser'`, and the read offers an edit or a withdrawal to an account only until FRU-701 and
  FRU-702.
- **A visitor's note is `mine` while it is open** (`EDITABLE_STAGES`). `mine` on a note done asks its
  author for a verdict (`checkOffered`, and the tab « To check » of the list), and the route of a
  verdict takes a session (FRU-294): a visitor would be asked for what the worker refuses.
- **Only `app.ts` imports `visitorDigestOf`**, and hands it to the routes as `visitorOf` of
  `CallerChecks`. A copy of `visitor-key.ts` with a guard taken out then reaches every route, and
  `visitor-key.test.ts` plants each guard out that way.
- **A key of another shape is no key**: exactly 43 characters of base64url, what the widget makes.
- **`0050_note_index_author_visitor` adds a column that may be empty.** No row moves: a note of
  before has no digest, and is nobody's on a browser.

- **A visitor edits through the route of a member's edit** (FRU-701). `callerOf` of `edit-routes.ts`
  answers who writes: a session, as before, or with no token the key of the browser, as
  `visitor:<digest>`. The route then compares it with `NoteIndex.authors` as it compares an account,
  reads the stage in the store and again under the lock of the row, and calls the same
  `NoteStore.edit`. No second path of a write.
- **`visitorMay(client, action)` is the one place that says what a visitor may do** (`visitor-key.ts`,
  `CallerChecks.visitorMay`): the setting of the site (FRU-703), `visitorEdit` for an edit and
  `visitorDelete` for a withdrawal, `while-open` or nothing; the stage is the route's.
- **A request with a token is never read as a visitor**: a session that ended is told `401`, and is
  not taken for the browser it came from.
- **An edit of a visitor counts with their replies** (`checkReplyLimit`): it writes a reply.
- **The reply names the visitor by the name the note was sent with**, « not verified »
  (`replyAuthorOf`). `NewEdit.author` takes a visitor now; `editText` already wrote one.

- **A visitor deletes through the route of a member's withdrawal** (FRU-702), with `callerOf` and
  `visitorMay(client, 'withdraw')`. The store closes the note as for a member: nothing is deleted
  there. Decision of the orchestrator for FRU-699, 2026-11-25: the ticket is closed as withdrawn in
  the tracker, not deleted.
- **The pin of a note a visitor deleted leaves the page, for everybody** (`note_index.removed_at`,
  `0051_note_index_removed_at`). The route marks the row (`NoteIndex.remove`) **before** the store
  withdraws, under the lock of the withdrawal: an index that does not answer is `502` with nothing
  withdrawn, and the mark is taken back (`null`) when the store withdraws nothing (review of the
  pull request, P1 `#371e6a`). The row is there: `NoteIndex.authors` named the visitor from it.
  `GET /feedback` drops the notes the index marks (`withoutRemoved`, a read of the primary key). An index that does
  not answer keeps the pins: a closed pin is shown rather than a read that fails. A member's
  withdrawal sets no mark: their words say the team sees it closed, and it stays (FRU-605).
- **Why a column and not the replies.** A read sees the replies only where the site shows them
  (`showComments`), and a withdrawal does not need them. The mark must hold wherever the read is.

### The reasons

- **Why the site is in the digest.** `authors` already reads the rows of one site. The site in the
  digest is a second wall: a digest read from the database, or a key copied from another site,
  opens nothing elsewhere. It is held by a unit case, since the first wall holds every route.
- **Why no salt of the worker.** The key has 256 random bits: no list of guesses reaches it, and
  a secret of the worker would make the digests change with it.

## A visitor the site signs (FRU-706)

### The rules, in short

- **`sites.visitor_identity`: `browser` or `signed`**, the card « How a visitor is recognised » of the
  tab « Access ». `browser` by default, for the sites of before too (`0064`). « A confirmed e-mail »
  comes with FRU-705. `clientOf` says it only where `writers` is `anyone`: a site of members has no
  visitor.
- **`sites.identity_key`: the key of the site, sealed** with `FRUITBACK_SECRETS_KEY` (`seal` of
  `secrets.ts`), as the keys of the connectors. Decision of the orchestrator, 2026-11-28: HMAC-SHA256
  with a secret for each site, shown once by the console, on the signed reporter that exists already,
  and no new secret of the instance. `POST …/sites/<id>/identity-key` (`manage-sites`) makes 32
  random bytes, keeps them sealed and answers them once; the list says `set`, `none` or
  `unavailable`, never the key. `addSite` never writes it.
- **`signed` takes a key first**: `POST …/sites` answers `400 identity-key-required` for a site with
  no key, and `identity-keys-unavailable` on a worker with no `FRUITBACK_SECRETS_KEY`. A row that says
  `signed` with no key is `browser` (`clientOf`).
- **`app.ts` opens the key for the request that names the site** (`withIdentityKey` of `namedClient`):
  it becomes the `identitySecret` of the client, which `verifyForClient` already read first for a token
  of a site (FRU-9). The sealed value goes. A key that does not open is no key: `browser`.
- **`visitorOf` of `app.ts` is the one function that says who a visitor is**, for the read, the note,
  the batch, the hour, the hold, the edit and the withdrawal (`CallerChecks.visitorOf`):
  - a token that verifies with the key of a site that signs: `signedVisitorDigestOf(site, sub)`, a
    SHA-256 with another prefix than the key of a browser, by `signed`;
  - no token, or on a site where anybody writes a token that is no identity (`isNoIdentity`: the
    worker key did not sign it): the key of the browser, by `browser`;
  - a session of the worker, valid or ended: nobody. A member is never a visitor, and one whose
    session ended is told `401`, as before.
- **A token that is no identity falls back on the key of the browser** in `attributionFor` and
  `replyAuthorFor` too: the note is a claim, counted as a visitor's. That is the criterion of the
  ticket. It replaces, on a site where anybody writes, the `401 invalid-identity` of a token that does
  not verify: a site that stopped signing, or a token that expired, must not cost a note.
- **A person the site signed is a visitor**: `attributionFor` says `visitor: true`, so the hour and
  the hold count them, by their digest. `authorOf` keeps `site` as the kind, with the digest, and
  `NoteIndex.authors` reads `site` rows as it reads `visitor` rows.
- **The read says `visitor: 'signed'`** beside `identified: true`, and the widget shows such a reader
  as a visitor (« You »). The widget keeps the key of the browser beside the token, to fall back on.

### The reasons

- **Why the digest and not `sub`.** The index needs only to compare; a `sub` is an id of the site's
  own users, and a copy of the database should not list them. The site is in the digest for the
  reason of FRU-700.
- **Why another prefix.** A `sub` is any text: one written like a key of a browser must not give the
  digest of that key. `visitor-signed.test.ts` plants the same prefix and sees the notes of the
  browser opened.
- **Why the fallback is limited to the sites where anybody writes.** Elsewhere a note needs a
  session, and a token that does not verify keeps its `401`, as FRU-330 says.

## A visitor known by a confirmed address (FRU-705)

- **`visitor_identity` takes `email` too**, « A confirmed e-mail ». The console offers it only on a
  worker that sends e-mail and signs the link (`confirmsEmail`), else `400 identity-email-unavailable`.
  A worker that lost its mailer reads such a site as `browser`.
- **`visitor_addresses` (`0065`): one row by confirmed browser**, the digest of its key and the digest of
  the site and of the address (`emailVisitorDigestOf`). `confirm` writes it and gives the notes of the
  browser on the site (`note_index`, `held_notes`) to the identity, in one transaction.
- **`visitorOf` reads it** on such a site: a confirmed browser is `email`, by the identity; one with no
  row is `browser`, `unconfirmed`. The read says `confirm: 'email'` to it, and offers no edit nor
  deletion; `callerOf` refuses them with `403 email-required`.
- **The link reuses the token of FRU-604**: the same HMAC construction under another derived key, the
  same 30 minutes. Single use is an atomic `Kv` count of its MAC, claimed before the confirmation and
  given back when the database did not keep it (reviews of #1013): two opens at once confirm once, and
  a database that did not answer does not spend the link. The link opens the page of the site, and the
  widget sends the token with its key: only the browser that asked confirms (`403 other-browser`
  elsewhere, and the link stays good). Decision of the orchestrator, 2026-11-28: the mailer the worker
  has, the link expires after 30 minutes.
- **Why not the token of FRU-604 itself.** It names a note, and is given to the browser that sent it;
  a link of an address names a browser and an address, and must serve once.

## Who can leave a note (FRU-330)

### The rules, in short

- **`writers` of a site: `members` (« Members only ») or `anyone` (« Anyone on the page »).** The
  decision of Mathieu of 2026-10-20 on FRU-286: a setting, closed by default. `clientOf` turns
  `members` into `write: 'authenticated'` on every site since FRU-703: a site that everyone reads
  and its members write is « Read only ». `0052` gave `anyone` to every site that everyone read,
  which took a note from anybody then, and a caller that names no `writers` gets `defaultWriters` of the visibility it asks when that
  visibility is new: `addSite` of a new site, `addSite` and `setSiteVisibility` of a site whose
  visibility changes. The extension sends the visibility alone, and « Everyone who visits » still
  opens a site to anybody's notes. A reply with no token asks for the
  write too (`replyAuthorFor`).
- **A new site is `members`, by the store and by the column.** `0021_sites_writers` adds the column
  with `anyone`, the value of every site that exists then: they took a note from anybody, and a
  migration does not close them in silence. `0022_sites_writers_default` makes `members` the default
  of a row written with no value. Both are generated: two schemas, two `db:generate`.
- **`addSite` with no `writers` keeps the value of a site that exists.** The console of before sends
  the address and the visibility again to change the visibility: it must not close a site that an
  admin opened.
- **One rule, `writesWith`, for the note, the batch, the reply and the read.** With `write:
  'authenticated'`, a write needs a token that verifies **and** is a session of the worker key
  (`verified.session`). A token that a site signs verifies for a read and is refused for a write.
- **The refusal of a write is the refusal of a read**: `401 { error: 'identity-required', reason:
  'identity-required' }` with no token, and `reason: 'session-required'` for a token that is no
  session. A token that does not verify keeps its `invalid-identity`.
- **The read says `canWrite: false` where this reader may not write**, in a `200` and in a `401`, and
  says nothing where they may: a worker of before says nothing, and the widget offers a note.
- **`POST /attachments` changes nothing**: it asks for a session of the workspace on every site, as
  `POST /screenshot` did before FRU-331.

### The guards, each planted out

`visitor.test.ts` takes each guard of `app.ts` and `feedback-routes.ts` out of a copy of its module,
and the case that holds it fails: the refusal of a note with no session, `canWrite` in the refusal of a read, the check of
`verified.session` in `writesWith`, and the session that `POST /attachments` asks for. The account suite plants three violations of the store: a new
site opened to anyone, a site closed again when a caller names no `writers`, and a site whose
`writers` never change. By hand, on 2026-10-21: `clientOf` without the visibility fails the table of
`accounts.test.ts` and four cases of `visitor.test.ts`.

## What a visitor may do on a site (FRU-703)

- **`visitor_edit` and `visitor_delete` of `sites`: `never` or `while-open`**, what a visitor with
  no account may do to a note of their own. No value reaches a note that is done or closed (the
  decision for FRU-699): the mockup's « Allowed » is not offered. `0052` adds them with `never`, the value of
  every site that exists then (a visitor could do neither); `0053` makes `while-open`, the default of
  the mockup, the default of a new site. Both are generated; `0052` adds one statement by hand, the
  `UPDATE` of `writers` above.
- **`addSite` keeps them on a site added again when the caller names neither**, as `writers`.
- **`clientOf` gives them to the routes (`visitorEdit`, `visitorDelete` of the client) only where
  `writers` is `anyone`**; absent is `never`. A row with another value gives `never`.
- **The console changes them through `POST …/sites`, for `manage-sites` only.** A value that is not
  one of the two answers `400` (`invalid-visitor-edit`, `invalid-visitor-delete`).
- **`visitorMay` of `visitor-key.ts` reads them for the routes**: the edit of a visitor (FRU-701)
  reads `visitorEdit` of the client, and the withdrawal (FRU-702) reads `visitorDelete`. Only
  `while-open` lets a visitor act; absent (a site of members, a client of `FRUITBACK_CLIENTS`) is no. `site-access.test.ts`, `sites-visitor-rights-migration.test.ts` and
  the account suite hold the rest; the guard of `manage-sites` and the change of `clientOf` were each
  taken out by hand on 2026-11-25, and the case that holds them failed.

## What a visitor may do to the notes of others (FRU-707)

- **`visitor_edit_others`, `visitor_delete_others` and `visitor_status_others` of `sites`: `never` or
  `while-open`**, the column « On notes of others » of the tab « Access » (`visitorOthers` of a site,
  `VisitorOthersRights`). `0068` adds them with `never` for every site, and a new site takes `never`.
  `addSite` keeps a right that the caller does not name, each on its own.
- **Only with « Hold new visitor notes »** (the decision for FRU-699): `POST …/sites` answers `400
  collaborate-needs-hold` for a right without it, read on the site as it will be after the request
  (turning the hold off while a right is open is refused too). `clientOf` gives `visitorOthers` to the
  routes only where anybody writes, the hold is on and one right is open; `visitorMay(client, action,
  'others')` reads the hold again.
- **`actsOn` of `edit-routes.ts` decides whose note it is**, from the author `NoteIndex.authors` names:
  `own`, or `others` for a visitor on a note whose author is another `visitor:` with the right of the
  site. A member is never `others`, and a note of a member or with no author known is no one's.
- **The routes**: the edit and the withdrawal take `others` as they take `own`, with a reply that
  names « a visitor » with no name; `POST /feedback/<id>/status` takes a visitor with no session in
  `postVisitorStatus` (`401` on a site that lets no visitor do it, as before), on an open note only,
  checked again under the lock of the write (`setStatus(…, whileOpen)` answers `status-changed`). A
  visitor's status sends no e-mail of a note done and calls no trigger. Each counts with the replies
  of the minute.
- **Every action on the note of another writes a version on every site**, whatever « Keep every
  version » says: `edit` and `delete` as before, and `status` with the status of before
  (`note_versions.status`, `0068`). `POST …/notes/<note>/versions/<version>/restore` puts back the text
  (`putTextBack`, the way of an edit, by the member) or the status (with the rights of `POST
  …/notes/<note>/status`), for `see-tracker`; a deletion is undone by `…/restore` of the note.
  A member undoes any action of a visitor (the decision for FRU-707): the status of before that a
  visitor changed goes back for any role that sees the tracker and reaches the site, even one that
  does not manage the sites. A guest, who does not see the tracker, gets `403 forbidden`.
- **A status goes back only while the note is still in the status the visitor set** (FRU-771, Kentō
  #6b3f1f on #1038). The version keeps it too (`note_versions.status_after`, `0070`, `asked` of
  `postVisitorStatus`). `setNoteStatus(…, { from })` reads the status of the row of `notes` with the
  row held (`heldStatusOf`, `FOR UPDATE`) before it writes, and refuses `status-moved` when it
  differs: `409 status-moved`. A visitor's status on the same row waits for that lock, so no status
  slips in between. Only the value counts: a note moved away and back to the status the visitor set
  goes back. A version of before `0070` has no `status_after` and is refused the same way: undoing
  a status the team may have set is the one loss to avoid, and a member still sets it by hand.
- **The text keeps no such check** (FRU-771). A version of an edit keeps the text of before, so the
  text an edit set is the next version's, or the note's. On a site that keeps every version, « Put
  this text back » is how a member goes back several edits at once: a check that the text is still
  the one the edit set would refuse every version but the last.
- **A text put back keeps the text it replaces, on every site** (FRU-773), as a version of the
  member, whatever « Keep every version » says. On a site that keeps no version, an edit of the
  author writes none: a text put back over a newer edit of the author erased it with no trace (the
  gap #1050 named here). A refusal (`409`) was the other way, and was not taken: the member keeps
  their action, the history shows what was replaced, and a member puts it back in turn. The author's
  own edits still keep nothing there: only a text that a member replaces from the history is kept,
  and the history shows it to the members only, as every version. The text kept is the one read
  before the write, as for an edit: an edit of the author in the same instant is not kept.
  `visitor-collaborate.test.ts` holds it, and takes the version out of a copy of `putTextBack`.
- **A version that did not happen is taken back**: when a member closes the note between the read
  and the write of a visitor's status, the store answers `status-changed`, `withVersion` forgets the
  version it kept, and the history shows nothing the visitor did not do.
- **The read** offers `editable`, `withdrawable` and `canSetStatus` on the open notes of other visitors
  to a visitor the worker knows (`others` of `notesOfReader`), with `versionsKept`. No new field: the
  widget offers the menu on a note that is not `mine` where the read says so.
- `visitor-collaborate.test.ts` holds each rule, and takes out the check of the author of a member on
  the route and on the read, and the version kept on every site, each in a copy of its module.

## The notes of a visitor in an hour (FRU-704)

- **`visitor_notes_per_hour` of `sites`: `0`, 5, 10, 20 or 50**, the line « Notes per visitor » of
  the card « Safeguards ». `0` is « No limit ». `0056` adds it with 10, the value of the mockup, for
  every site, those of before included: Fruitback has no users yet, and a site open to anybody is
  the one to protect. A row with another value counts as 10, never as « No limit ».
- **`clientOf` gives it to the routes only where `writers` is `anyone`, and only above `0`.** Absent
  (« No limit », a site of members, a client of `FRUITBACK_CLIENTS`) counts nothing.
- **`POST /feedback` counts after the place is chosen and before any write** (`visitorLimit` of
  `feedback-routes.ts`): a note that would be refused for another reason spends nothing. A batch
  counts each of its notes. Only a caller with no token is counted.
- **Two counts of an hour, by site, on `chargeRateLimit`** (`checkVisitorNotes` of `rate-limit.ts`,
  `windowMs` of an hour): the digest of the key of the browser at the limit, and the address at
  `VISITORS_PER_ADDRESS` (3) times it. It builds on `checkReplyLimit`, as the ticket asked, and keeps
  its rules: atomic `incr` first, a refused call counted, the estimate of the sliding window.
- **`429 visitor-limit` carries `perHour`**, and the widget says « Send it again later », not « in a
  minute »: with the estimate of the window, a visitor who kept sending waits up to two hours, so no
  time is promised.
- **The site `playground` of the dev worker says « No limit »**: every spec of the suite sends to it
  from one address. `POST /__dev/guards` makes a site `guards` in a workspace of its own, at the same
  origin, for the specs of the safeguards.

## The notes their visitors deleted (FRU-704)

- **`deleted_notes_keep_days` of `sites`, 30 by default** (7, 30 or 90, `DELETED_NOTE_KEEPS`), the line
  « Deleted notes » of the card « Safeguards ». `0061` adds it for the sites of before too. The routes
  do not need it: only the console and the sweep read it, in SQL.
- **The deletion is still `removed_at` of the index** (FRU-702). `deleted-notes.ts` reads it
  (`of`), takes it off (`restore`, one `UPDATE … FROM sites` that checks the days) and erases what ran
  out (`sweep`).
- **A note of a tracker keeps a row, with `erased_at`.** Deleting its row would bring its issue back
  on its page: `GET /feedback` hides a deleted note by the mark of its row (`withoutRemoved`). So the
  sweep clears the words of the row and marks it; `filtered` of `notes-index-postgres.ts` leaves an
  erased row out of every list and count of the console. A note the worker keeps has no issue
  elsewhere: its rows go whole.
- **The sweep** runs on the timer of `sweepDoneNotices` (`server.ts`), `DELETED_SWEEP_BATCH` (500) at
  a time, rows locked with `SKIP LOCKED`, and the partial index `note_index_by_removal` holds only the
  rows that wait.

## The versions of a note (FRU-704)

- **`keep_note_versions` of `sites`, on by default** (the mockup draws it on), the line « Keep every
  version » of the card « Safeguards ». `0060` adds it on for the sites of before too. `clientOf` gives
  `keepNoteVersions` to the routes only where `writers` is `anyone`, as the other safeguards.
- **`note_versions` holds one row by edit and by deletion** (`note-versions.ts`): the text before an
  edit, or the text of a deleted note, who (`member` with its account, or `visitor` and nothing more)
  and when. Its foreign key is the row of the note in `note_index` (`ON DELETE CASCADE`), so a version
  goes with its note, its site and its workspace, and the purge of a note takes its history.
- **The routes write it before the change** (`withVersion` of `edit-routes.ts`), after every guard: a
  change that does not happen takes it back, and a store of versions that fails is `502` with nothing
  changed. Writing it after would lose the text of before when the second write fails.
- **50 versions of one note at most** (`NOTE_VERSION_LIMIT`), the oldest going in the same transaction:
  an edit of a visitor counts with their replies of the minute, and a text is 5,000 characters, so a
  note holds 250 KB of history at most.
- **The console reads them in `GET …/notes/<note>`** (`console-tasks.ts`), for a role that sees the
  tracker. A store of versions that does not answer leaves them out, and the note is read.

## The notes of visitors that wait for a member (FRU-704)

- **`hold_visitor_notes` of `sites`, off by default**, the line « Hold new visitor notes » of the
  card « Safeguards ». `clientOf` gives `holdVisitorNotes` to the routes only where `writers` is
  `anyone`.
- **`held_notes` holds the note as the route would have sent it**, in JSON (`noteSchema` reads it
  back), with the digest of the browser key and the moment. Its key is the site and the id of the
  note, so a note sent again is held once. It goes with its site (`ON DELETE CASCADE`).
- **`POST /feedback` holds after the count of the hour** and before any file or write: `202`,
  `held: true`. A note that names files goes the usual way, which refuses it (a visitor sends none).
- **The console answers through `console-held.ts`**, and an approval sends through `sendHeldNote` of
  `feedback-routes.ts`, built in `app.ts` as `readNote` is: the site read again with no `Origin`, the
  routed store, the first place. `take` claims the row for `HELD_CLAIM_MS` (an hour, far above the 10 s
  a tracker read may take) in one `UPDATE … RETURNING`, and answers the claim as a token; `done` and
  `release` act only on the row that still holds that claim. The row goes only once the note is in its
  place, and a failure or a throw releases it. A `done` that fails after the send is asked once more,
  then logged: the answer stays `200` (reviews of #987). No e-mail of a note done is offered, and no agent starts: the visitor left.
- **30 days, `HELD_NOTE_KEEP_MS`**: the reads ignore an older row at once, and `sweepHeldNotes` runs
  on the timer of `sweepDoneNotices` (`server.ts`).

## The demo site of the landing (FRU-645)

### The rules, in short

- **`FRUITBACK_DEMO_SITE` names one site, the demo of the hero of fruitback.com** (`demoSite` of the
  configuration, `demo-site.ts`). A value that is not one id (`DEMO_SITE_ID`) is refused at boot. The
  Cloud names the site its administrator made; the worker of development names `demo`, which `POST
  /__dev/demo` makes.
- **Its notes go one hour after they are written** (`DEMO_NOTE_KEEP_MS`). `sweepDemoNotes` runs every
  `DEMO_SWEEP_MS` (5 minutes) in `server.ts`, so a note lives an hour and five minutes at most. It
  erases through `eraseNotes` of `deleted-notes-postgres.ts`, the erase of « Deleted notes », taken out
  of that sweep for both: a note the worker keeps goes whole, a note of a tracker keeps a row with no
  words, marked `removed_at` and `erased_at`. Then the `held_notes` older than an hour, and the cached
  reads of their pages (`sweepAndForget`). The index finds every note: a note whose row a failed write
  did not make gets one at the next read of its page (`refresh`), and goes at the pass after. A delete
  of the old rows of `notes` with no row of the index was tried and taken out (Kentō #89c43c, #a03910
  on #1062): it raced the batch of the index, for a case that the next read mends.
- **A reader sees only the notes of their browser there** (`onlyTheirs` in `getFeedback`, after
  `notesOfReader`): the notes that are `mine`, an open note of the key of the browser or of the
  account. A reader the worker cannot name reads none.
- **The safeguards of the site are the console's**: « Notes per visitor » counts as on any site.
  « Hold new visitor notes » stays off on the demo: a held note shows no pin until a member approves
  it, and the demo is the pin. « On notes of others » is closed by the code, whatever the row says:
  `clientNamed` of `request-context.ts` gives the demo site with no `visitorOthers`
  (`closedToOthers`), so `visitorMay(…, 'others')` answers no on every route and in the read. The
  read hides the notes of others, and a visitor must not act on one by its id (Kentō #d16cfa on #1062).
- **The site is compared as the read names it**: `normalizeClientId` only trims, and `readConfig`
  trims `FRUITBACK_DEMO_SITE`, so `isDemoSite` compares two trimmed ids exactly; ids are not folded
  to one case anywhere in the worker.

### The reasons

- **A variable of the operator, not a setting of the site.** A setting would be a migration, a line in
  the tab « Access » and a value of `POST …/sites`, for one site of the Cloud; and any workspace could
  turn it on and lose its notes after an hour. The variable needs none of it, and only the operator
  sets it. No job of the CI and no service of a third party: the worker already has its timers.
- **Every five minutes, not every hour.** « Erased every hour » with a pass each hour would keep a
  note up to two hours, or erase one written a second before the pass. An hour after it was written,
  looked for every five minutes, is a promise the landing can say.
- **Only the reader's notes.** The landing is the page of the product that anybody reaches: a note of
  a stranger on it, an insult or a link, is the one thing the demo must not show. A visitor sees what
  they wrote, which is what the demo is for. The read is filtered after the cache, so the cached
  answer of the page is shared and never served whole.

## The notes in PostgreSQL (FRU-218)

Mathieu decided on 2026-10-13 that a worker always has PostgreSQL, self-hosted too. Nothing can take
SQLite out while the notes have no other home: this is that home. It is a store an operator names,
`FRUITBACK_STORE=postgres`, and not the default yet (FRU-225).

### The rules, in short

- **`notes-postgres.ts` is `sqlite.ts` on two tables of the database**, `notes` and `note_comments`:
  the same columns, the same `FB-<n>`, no page to open, its own stages, and nothing in the worker
  that writes a reply. `note-rows.ts` reads a row of either database, and imports neither.
- **Every read names its site.** One database holds the notes of every workspace, so a read that
  names no site gets the notes that name none, where `sqlite.ts` answers the whole page. The
  conformance suite takes the reason from the subject (`readWithNoClient`) and reports that case as
  skipped, not passed.
- **`client_id` holds no foreign key to `sites`.** The copy of a SQLite file (FRU-220) writes ids of
  clients that are not sites, and a key would refuse it. The notes of a site that is removed go by
  code instead (FRU-194, below).
- **The note is a `TEXT`, parsed and never trusted**, as for a file. `JSONB` was not taken: it
  refuses the `\u0000` that a note may hold (`TEXT` holds its six characters), and a row that is
  wrong must cost one pin, which a reader of text decides.
- **The page is under a hash index.** A B-tree refuses an address of 6 400 characters that do not
  compress (measured on 17.11, the sentence is in `postgres-schema.ts`), and the note would not be
  kept at all. The ticket asked for an index (page, client): the site is read in the rows of the
  page, and `notes_by_client` is the index of the notes of one site.
- **The numbers are an identity that takes a value when one is given**: the copy of a SQLite file
  (FRU-220) keeps the `FB-<n>` that people quoted, and then moves the sequence.
- **`forget` reads the notes of the whole instance**, in one transaction with the deletion, and
  filters on the rows: a note is text. It is the command of whoever runs the worker. A site that goes
  takes its notes by itself (FRU-194), so `forget` has no filter by site.
- **A batch is one transaction**: every note, or none and a `StoreError`. No parent: a row is not
  an issue of a tracker.
- **The store is loaded at its first call** (`postgresNoteStore` in `postgres-stores.ts`), like the
  accounts. `name` and `scope` are read with no call, so they are written there too, and
  test:`says its name and its scope before any call, as the store it loads says them` holds them
  equal.
- **Every failure is a `StoreError`**, a statement that the database refuses too: the worker
  answers `502 store-unavailable`, and the widget keeps the note.

### The migration

One migration, generated, that only adds: two tables, their sequences, three indexes. **Its number
is taken at the merge**: a pull request that is rebased after another one merged a migration
removes its own SQL file, snapshot and entry, and generates again.

## The notes of the SQLite file, copied into PostgreSQL (FRU-220)

### The rules, in short

- **`migrate-to-postgres --notes <file>` copies the notes and their replies**, in a run of its own:
  never with `--accounts` and `--sessions`. That copy goes into a database that no worker started
  on, and this one applies every migration first. The runbook is « Switch 1 bis » of
  `apps/worker/cloud/README.md`.
- **A note keeps its number, and no number is given twice.** The ids of the file are written as
  they are, and each sequence goes to the largest number the file ever gave: `sqlite_sequence`
  holds it, and a note that was deleted is in it
  (test:`goes on after the largest number the file ever gave, a deleted note included`).
- **The note is copied byte for byte**, from the column of the file into `notes.payload`: a note of
  that file is of the kind of before FRU-378, which no worker after 0.4.0 reads: the copy and
  `rewrite-notes` run on 0.4.0 (`docs/self-hosting/upgrade.md`). After it, a file that holds a note
  that `parseNote` does not read is refused, with its rows (FRU-449, review of #612). `--client` and `--no-client` change the column `client_id`
  and nothing inside the text, whose `client.id` stays the one of before: no read compares the two.
- **A date must come back as it is written.** The file holds ISO text and the database
  milliseconds. A row whose date does not is refused, with its number: the digest compares the
  dates as milliseconds, and would not see a rounded one.
- **A note that goes to no site is copied, and said.** The store of the database has no foreign key
  on the site (FRU-218), and a read names a site. The command writes « NOT A SITE of this database »
  on the line of such a client. It does not refuse: the notes of a site that is gone are still the
  operator's to keep or to forget.
- **The same file twice writes nothing; the same file under another `--client` is refused**
  (test:`holds the same rows under another name of site as other rows: a second run with another
  --client is refused`): the comparison is on the rows as they would be written.
- **`--sessions` alone does not exist.** The ticket asked for it only if a session of a worker with
  no accounts can be given to a member. It cannot: test:`reads no site for members, whatever
  workspace it names: each reviewer pairs again, once` measures `401` for a session that names no
  workspace or the one of `FRUITBACK_CLIENTS`, and `401` at the first refresh of one whose
  workspace was rewritten. Each reviewer pairs again.

### The reasons, and what was measured

- **The sequence is set before the commit, and is not in the transaction.** A commit that fails
  leaves the sequence forward and no row: a gap in the numbers, and nothing else. A dry run does
  not touch it: test:`keeps nothing on a dry run, not even a number, and says what the next one
  would be`.
- **Played backwards**, on PGlite and PostgreSQL 17.11: with `sqlite_sequence` ignored, 2 tests
  fail; with no `setval`, 4; with no comparison after the copy, 2.
- **The copy holds every row in memory**, as the copy of the accounts does. The size of the file
  of the Cloud is not known here, and no large file was tried.

## The copy of the SQLite files into PostgreSQL (FRU-145)

`node server.mjs migrate-to-postgres --accounts <file> --sessions <file> [--dry-run]` copies the
accounts and the sessions of a worker on SQLite into the database of `FRUITBACK_DATABASE_URL`. It is
the tool of the first switch of the Cloud, and of any self-hoster who moves. The steps of the switch
are in `apps/worker/cloud/README.md`.

### The rules, in short

- **A command, and not a route**, for the reason `pair` gives: whoever can run it already holds the
  secrets. It is in `cli.ts`, and `postgres-copy.ts` does the copy. That file imports Drizzle, so
  `cli.ts` reaches it through `postgres-stores.ts`, at the call.
- **The two files are never opened.** Each one is copied with its `-wal` into a folder of the
  system, and the copy is read. The files are the way back of the switch.
- **The target is made by the migrations of Drizzle up to `COPY_SCHEMA`, and no further** (FRU-146).
  That migration, `0001_connector_settings`, is the last one whose tables are the ones of the two
  files. The copy writes rows only, and the worker applies the later migrations when it starts, as
  on any database: they move the people and the workspaces into the tables of better-auth. So one
  statement moves a row, whether the copy or a worker of before wrote it, and the copy runs from any
  image, before or after FRU-146.
- **The columns of each table are compared on both sides first**, and a file of another version is
  refused: a column on one side only would be lost in silence. `accounts`, `logins`, `workspaces`
  and `members` are written in `postgres-copy.ts`, as `COPY_SCHEMA` has them. **A later migration
  that changes another table of the copy fails `postgres-copy.test.ts`: write that table in
  `postgres-copy.ts` as it was.**
- **One transaction, with an advisory lock in it** (`pg_advisory_xact_lock`, a number that the
  migrations do not use). An interruption leaves nothing.
- **A database with a row in any of the eleven tables is refused**, unless it holds exactly the rows
  of the files: then the command writes nothing and ends with 0. That is a run that went to its end.
  A row in `user`, `account`, `organization` or `member` is refused too: those tables are empty
  until the worker starts. **Once a worker started on the database, the copy is refused**: the
  tables of the files are gone. test:`refuses a database on which a worker started since the copy,
  and says why`.
- **The end is a count and a digest of the rows of each table, file against database**, read again
  inside the transaction through the schema. A difference rolls back and ends with 1. `--dry-run`
  does everything and rolls back.
- **The sign-in links are not copied.** They live 15 minutes, and the worker is stopped for longer.
- **No message holds the address of the database**, as everywhere in `postgres.ts`.

### The reasons, and the measurements

- **Why a copy of the files.** SQLite writes a `-shm` beside a file in WAL mode as soon as a reader
  opens it, and a checkpoint moves the journal into the file: a reader changes the digest of what
  it reads. With the files opened in place of their copies,
  test:`writes nothing beside the two files, and leaves them as they were` fails (control planted,
  2026-10-11). The rows of a worker that was just stopped can be in the journal only: the same test
  reads the file without its `-wal` and finds no table, and with the line that copies the `-wal`
  removed, test:`copies every row: a session opened before refreshes after, and a sealed connector
  opens` fails. So the copy reads a folder that it cannot write:
  test:`reads the two files in a folder that it cannot write`.
- **What « the same » means after the copy.** The digests of the tokens and the sealed keys are
  copied as they are, so the test reads them as a worker would: the refresh token of a session of
  the file is accepted by the session store of PostgreSQL, and the key of a connector opens with
  `FRUITBACK_SECRETS_KEY`.
- **A row is compared by its values, in the order of the columns of the schema**, as JSON. An
  instant is a number on both sides: the schema answers a `BIGINT` as a number, which is why the
  target is read through it and not with a raw statement. The rows are sorted as text in the
  process: SQLite and PostgreSQL do not sort text in the same way.
- **The interruption is planted, and so is the lost row.** A trigger stops the insert of the last
  table: test:`leaves nothing when it stops in the middle, and gives the same result when it runs
  again`. Another one removes a pairing as soon as it is written:
  test:`fails its final count when a row goes missing in the target, and keeps nothing`.
- **Idempotence is « the same rows », not « a mark that the copy ran ».** A mark would say nothing
  of what a worker wrote after it: test:`writes nothing again when it runs a second time`,
  test:`refuses a database that holds other rows, and writes nothing`. A row in a table that
  is not copied counts too (raised in review): a sign-in link made since the copy is a row that
  the files do not have, test:`refuses a database that holds these rows and a sign-in link made
  since`.
- **The command runs as a process against a server** in
  test:`copies, ends with 0, and never prints the address of the database`: a dry run, the copy, a
  second run, and a file that does not exist, which `node:sqlite` would otherwise make.

## The accounts in the tables of better-auth (FRU-146)

A person, a way to sign in, a workspace and a membership are rows of `user`, `account`,
`organization` and `member`: the tables of better-auth. **Nothing changes for a caller.** The sign-in
code of before is still the one that runs, `AccountStore` is the same interface, and better-auth
served no route then (FRU-147 serves it). The rows are where better-auth reads them, so the slice that signs a
person in with it (FRU-147) has no data to move.

**Nothing changes on SQLite**: `accounts-sqlite.ts` keeps its four tables. FRU-150 made it a test
fixture, `accounts-sqlite.fixture.ts`.

### The rules, in short

- **`accounts-postgres.ts` reads and writes the four tables itself**, with Drizzle, for `signIn`,
  `account`, `setLocale`, `localeOf`, `createWorkspace`, `memberships`, `role` and
  `deleteWorkspace`. better-auth does not run for these calls, so its layer (`auth-at-rest.ts`) is
  not between this store and the table. **No statement of the store gives a value to a token column
  of `account`, to its scope or to its password**: test:`writes each row as better-auth expects it,
  and no token of a provider`, test:`writes a new sign-in and a new workspace as it writes a moved one`.
- **The ids do not change.** `acc_…` is the id of a `user` and `ws_…` the id of an `organization`.
  They are in the access tokens, in `reporter.id` of the notes already written, and in the sessions
  of the extensions. A row of `account` and of `member` gets an id it did not have: `lgn_` and
  `mem_`, then 20 hexadecimal characters, as `authId` gives.
- **What each column holds, for a row of before and for a new one:**

  | Column                                    | Value                                                                                      |
  | ----------------------------------------- | ------------------------------------------------------------------------------------------ |
  | `user.name`                               | the name, or the empty text when the person has none                                       |
  | `user."emailVerified"`                    | `true`: every way to sign in that reaches the store proves the address                     |
  | `user.locale`                             | the language the person chose, or `NULL`                                                   |
  | `user.image`                              | `NULL`                                                                                     |
  | `account."providerId"`                    | `email`, `github` or `google`: the `provider` of before                                    |
  | `account."accountId"`                     | the `subject` of before: the address for `email`, the id the provider gives for the others |
  | `organization.slug`                       | the id of the workspace                                                                    |
  | `member.role`                             | one of the four roles, in one word                                                         |
  | an instant (`"createdAt"`, `"updatedAt"`) | a `timestamptz`, to the millisecond of the `BIGINT` of before                              |

- **`user.name` takes no `NULL`, so « no name » is the empty text.** `accountOf` reads it as no
  name, and a sign-in that brings a name fills it. A row of before that held `NULL` or the empty
  text is the same row now.
- **`organization.slug` was the id of the workspace.** better-auth requires a slug, unique. A
  workspace had no slug that somebody read, so it got the one value that is already unique and
  never changes. Since FRU-715 it is the short name of the workspace, with its own rules: see
  _The short name of a workspace_ below.
- **`locale` is an additional field of `user`**, in `authOptions` and in `auth-schema.ts`, with
  `input: false`: a sign-up of better-auth cannot give it.
- **`roleOf` stays strict.** `member.role` is text, and better-auth reads `guest,admin` as two
  roles. For the worker a value that is not one of the four words is no role: the person reads
  nothing. test:`reads a role that is not one of the four as no role, « guest,admin » too`.
- **One identity at a provider is one row**: `UNIQUE ("providerId", "accountId")` on `account`,
  which the DDL of better-auth does not have. It is what the primary key of `logins` said, and the
  insert of a sign-in names it as its conflict. test:`refuses a second row for one identity at a
  provider`.
- **A site and a connector are of an `organization`**, with `ON DELETE CASCADE`. Removing a
  workspace is one `DELETE` of its `organization`: its members, its invitations, its sites and
  their destinations, its connectors and their deliveries go with it.
  test:`removes the sites, the connectors and the deliveries of a workspace with it, and of no other`.
- **The copy of the SQLite files still writes the tables of before**, and the worker moves the rows
  when it starts: see _The copy of the SQLite files into PostgreSQL_.

### The migration, and what it refuses

`0002_accounts_in_better_auth` adds `user.locale` and the constraint on `account`, copies the four
tables, points the two foreign keys at `organization`, and drops the four tables. **It is one
transaction with the other migrations of the run** (FRU-180): a failure leaves the database as it
was, and the worker answers `502` until somebody acts.

- **It is the one generated migration with statements added by hand**: the four `INSERT … SELECT`.
  `drizzle-kit` writes no copy of rows. It also wrote the `DROP TABLE … CASCADE` first, then dropped
  by name the two foreign keys that the `CASCADE` had just taken: as generated, the file fails. So
  the statements are in another order, and the tables go last, with no `CASCADE`. A view or a key
  that somebody added on one of them stops the migration, where `CASCADE` would remove it in
  silence.
- **It joins no row that it did not make.** Nothing wrote the four tables of better-auth before it:
  no route serves better-auth. A person who is already in `user`, with the address or the id of an
  account, is a row that nobody can explain, and the unique constraints refuse the copy: nothing
  moves and nothing is dropped. test:`moves nothing and drops nothing when a person is already in
  the table of better-auth`.
- **An instant keeps its millisecond**: `'epoch' + created_at * interval '1 millisecond'`, which is
  exact, where `to_timestamp(created_at / 1000.0)` goes through a float. The memberships of a
  person are read in the order they were made, as before:
  test:`finds each membership and each role again, in the order they were made`.
- **`gen_random_uuid()` gives the ids of the moved rows**, cut as `newId` cuts one. It is in
  PostgreSQL since version 13, with no extension.
- **The image of before does not read this database any more.** It finds more migrations than it
  has, leaves them alone (FRU-180), and then reads `accounts`, which is gone: every read answers
  `502`. The way back is a dump taken before the deployment, restored with the image of before:
  `apps/worker/cloud/README.md` has the steps.

### What the tests hold

`accounts-move.test.ts` starts from a database of the image of before, with rows as its stores
wrote them, and applies the migrations as a worker does when it starts, on PGlite and on a server.

- Each person is found under the same id, by each way they signed in with:
  test:`finds each person again, under the same id, by each way they signed in with`.
- A session of the extension that was opened before reads its sites after, and refreshes:
  test:`lets a session of the extension that was opened before read its sites, and refresh`. Its
  control removes the membership: test:`refuses that session the moment its person is no member any
  more`.
- better-auth has nothing to create on the database that was moved:
  test:`leaves better-auth nothing to create and nothing to add on the database it moved`.
- The two conformance suites pass on the store with no change to a case.

**Not measured:** a database of real size. The migration holds the four tables for the time of four
`INSERT … SELECT` and of two foreign keys that PostgreSQL validates, in a transaction that the first
call of the worker waits for.

## The console signs in with better-auth (FRU-147)

The worker serves the sign-in of better-auth under `/console/auth/`. It came **beside the path of
before**, which did not change; the console moved in FRU-148, and FRU-150 removed the path of
before: see _The sign-in of before and the accounts file go_ below. What this section says of « the
path of before » is how the two lived together until then.

### The rules, in short

- **`auth-routes.ts` serves `/console/auth/*`, under the limit of the worker**, with the headers of
  `consoleCors` added to the answer: better-auth sets none. **Only the paths of `SERVED_PATHS`** in
  `auth.ts` reach better-auth; any other one answers `404` before it reads the request. A route that a
  plugin adds is closed until somebody names it there with its reason. The routes of the organization
  plugin have their own list and their own file: see _The organization plugin_ below (FRU-149).
- **A reading of the cookie that renews the session renews the cookie** (FRU-208). `sessionOfCookie`
  asks `getSession` with `returnHeaders`, keeps the `Set-Cookie` of the session beside the request,
  and `handleRequest` adds it to the answer that leaves (`withRenewedCookie`). Measured on 1.7.7: a
  session last renewed two days ago moves its end in the row at the next `GET /console/me`, and the
  answer had no `Set-Cookie`; the same reading with `returnHeaders` hands back the cookie of the
  sign-in, token and attributes, with `Max-Age=604800`. A new route that reads the cookie through
  `sessionOfCookie` gets this with nothing to write.
- **A change on a route of better-auth carries the `Origin` of the console** (FRU-212, decided for
  Mathieu on 2026-10-12): `handleAuthRoutes` applies `mutationAllowed` to every call that is not a
  read, before it hands the request over. Read in `api/middlewares/origin-check.mjs` of 1.7.7:
  `validateOrigin` takes `origin || referer`, has no option that asks for the `Origin`, and returns
  at once for a request with no cookie. `trustedOrigins` as a function of the request was tried and
  left: it refuses the `Referer` of the console, but better-auth always adds its own address to the
  list, so the `Referer` of the worker still passed. **A provider that comes back by a `POST`**
  (`response_mode=form_post`: Apple) posts from its own origin, and is refused here: adding one
  means naming its callback as an exception, with a test.
- **A rejection of better-auth is a `502`**, with its reason in the log and no address of the
  database: `auth.handler` rejects on a schema that is wrong.
- **The link of the e-mail is the worker's own two routes.** `POST /console/auth/email` calls
  `signInMagicLink` in the process; its `sendMagicLink` hands the token to the route, which writes
  `<console>/sign-in#<token>` and sends it by `mail.ts`, in the language of the person.
  `POST /console/auth/email/redeem` takes the token in its body, calls `magicLinkVerify` in the
  process, and **hands the browser the `Set-Cookie` and nothing else of its answer**, which holds the
  token of the session. `/sign-in/magic-link` and `/magic-link/verify` are in `disabledPaths`: closed
  to a request, open to `auth.api` (measured). The limit of 3 links per address per 15 minutes
  (`EMAIL_LINKS_PER_WINDOW`, in `auth-routes.ts` since FRU-150) had the key of the path of before,
  so the two paths together sent 3.
- **`sendMagicLink` takes no mailer.** better-auth calls it in the middle of `signInMagicLink`, so the
  route leaves its delivery in a map under a ticket, and names the ticket in the `metadata` of the
  call (`sendLinkThrough`). A call with no ticket sends nothing, and throws.
- **The routes under `/console/` take the cookie**, and since FRU-150 no token.
  **With the cookie, a call that is not a read needs the `Origin` of the console**, and a
  request with none is refused (`callerOf` in `console-api.ts`, `mutationAllowed` in
  `auth-routes.ts`). `consoleCors` lets a request with no `Origin` through: it is not the check.
- **A session is ended by its id, with a route of the worker**: `DELETE /console/sessions/<id>`, of
  the person of the cookie only. `GET /console/sessions` lists them, with no token. The routes of
  better-auth that name a session by its token are closed (FRU-181).
- **An address that a provider did not verify creates no account.** A `databaseHooks.user.create`
  refuses a person whose `emailVerified` is not `true`. A link of the e-mail proves its address;
  better-auth already links no unverified address to an account. Nothing is in `trustedProviders`.
- **GitHub takes an OAuth App of its own**, `FRUITBACK_AUTH_GITHUB_OAUTH`: an App has one callback,
  and the App of before had another. Google takes the client of before with the callback of
  better-auth. **No picture is kept** (`mapProfileToUser`), as
  the accounts of before kept none.
- **A session lasts 7 days, and each day it is used moves its end by 7 days** (`SESSION_TTL_SECONDS`,
  `SESSION_RENEWAL_SECONDS`): the defaults of 1.7.7, written. No cookie cache: a session that is
  ended is refused at the next call. `SECURITY.md` gives the numbers, and `security.test.ts` holds
  them.
- **`FRUITBACK_AUTH_TRACK_IP=1` keeps the address and the user agent of a session, and turns the
  limit of better-auth on** (decision of 2026-10-11). Off, which is the default, a
  `databaseHooks.session.create` empties both columns. On, the worker writes the address that
  `resolveClientIp` read in `x-fruitback-client-ip`, over anything the caller sent, and that header
  is the only one better-auth reads (`ipAddressHeaders`).
- **The limit of better-auth counts in the `Kv` of the database** (FRU-229), through
  `rateLimit.customStorage`: `rateLimitStorageOn` of `auth.ts`. Left to itself, 1.7.7 counts in a
  `Map` of its module, because the worker refuses `secondaryStorage`: N replicas let N times its
  ceilings through. The interface of 1.7.7 is one `consume(key, rule)`, and one `incr` answers it,
  as better-auth answers it on a secondary storage. `storage: "database"` was not taken: a table and
  a migration more, and two or three statements for each request. The window is fixed. **A
  `KvError` is not caught**: better-call calls the limiter outside its `try`, so it goes up through
  `auth.handler`, and `handleRequest` answers `503 limiter-unavailable`. Two instances in one process
  share the `Map` too, so the test reads the count in the table: on the code of before it holds none.
- **A sign-in that fails goes back to `<console>/setup?error=<code of better-auth>`**
  (`onAPIError.errorURL`). The console gives each code its sentence (FRU-148).
- **A sign-in with a provider starts by a navigation**: `GET /console/auth/start/<github|google>`
  (FRU-148) calls `signInSocial` in the process and answers `302` to the provider, with the cookie of
  the state. `/sign-in/social` stays served, and sets that cookie on the answer of a `fetch`, which
  WebKit did not send back between two sites. A provider this worker does not have goes back to the
  console with `oauth_provider_not_found`.
  A navigation marked `Sec-Fetch-Site: cross-site` goes back to the console with
  `started_from_another_site` and makes no state (FRU-211): the call in the process skips the check
  better-auth makes on `/sign-in/social`. `same-site`, `same-origin`, `none` (an address typed by
  hand) and no header at all start the sign-in. A link to this route from a page of another site,
  in a document or a mail read in a webmail, therefore lands on the sign-in screen.
- **`GET /auth/providers` says `betterAuth: { email, github, google }`** when better-auth is on, and
  nothing more when it is off: a console of before reads the answer it always read.

### The reasons, and the measurements

Read on better-auth 1.7.7, in `plugins/magic-link/index.mjs`, `@better-auth/core` `social-providers`,
`cookies/index.mjs`; measured in `auth-routes.test.ts`, on PGlite and on PostgreSQL 17.

- **better-auth creates an account for an address that GitHub did not verify, and opens its session**
  (measured on 1.7.7, `emailVerified` false in the row). It links no such address to an account that
  exists (`account_not_linked`). test:`makes an account for an address that GitHub did not verify,
  without the hook of the worker` is the control of the hook.
- **GitHub: better-auth takes the address of the profile**, or the primary one when the profile shows
  none, and reads its `verified` in `/user/emails`. The path of before took the primary verified
  address. The two differ for a person whose public address is another verified one: they then
  reach the account of that address.
- **Google: better-auth reads the identity in the id token** that the token endpoint answers, and
  checks no signature. The path of before asked Google's user info. The token comes from Google over
  TLS in the answer to the worker's own request, so nobody else wrote it.
- **The digest of a link, three times.** `storeToken: 'hashed'` keeps `magic-link:<base64url of the
  SHA-256 of the token>`, `verification.storeIdentifier: 'hashed'` digests that, and the layer of
  FRU-181 digests it again. None of the three, nor the token, is in a row:
  test:`keeps the link as a digest of a digest, which opens nothing when a copy presents it`. The
  value of the row is `{"type":"magic-link","email":…}`: no secret.
- **A link spent twice**: `consumeVerificationValue` deletes the row in one statement, so of two calls
  at the same moment one finds it. The other gets a redirect to `INVALID_TOKEN`, which the route
  answers as `401`.
- **better-auth signs up a new address by a link**, with an empty name and a verified address, as the
  path of before did. The language of the browser that opened the link is kept when the account has
  none.
- **The state of a sign-in with a provider** is a cookie `__Secure-fruitback.oauth_state`, encrypted,
  `HttpOnly`, `SameSite=Lax`, ten minutes; its path was `/` and is `/console/auth` now (measured).
- **A test that needs a session with a password** says, in `withTestSignUp`, that its address is
  proven: the hook refuses a sign-up with a password otherwise, and that sign-up is off in the worker.

**Not measured here:** Safari; and the two OAuth applications for real, which need Mathieu. The
measures in a browser are in the pull request of FRU-147.

## The organization plugin: one role for a member, and what a guest does not read (FRU-149)

Four routes of the organization plugin of better-auth are served, each under a rule. It is what the
screen of the members and the invitations are built on (FRU-104). `SECURITY.md`, « What the console
may change, and who », says what is protected; this section says how to change it.

### The rules, in short

- **A route of the plugin is open when `ORGANIZATION_PATHS` of `organization-paths.ts` has a rule for
  it, and for no other reason.** A rule is a method, the action of `RIGHTS` the caller needs (or
  none: any member), and the fields the call may hold, each with what reads it. To open a route,
  write its rule, its line in `SECURITY.md`, and its line in the matrix of
  test:`answers each role, on each open route of the plugin, what its rule says`, which fails on an
  open route that it does not ask.
- **`auth-organization.ts` reads a call before better-auth does**: the path and the method, the
  cookie, the `Origin` of a change, the fields, the one role of the caller in the workspace the call
  names, then `can`. It then writes the request that better-auth reads, with those fields and no
  other. Never forward the request of the caller: `organizationSlug` names another workspace than
  the one whose role was read, and `filterField` reads any column of `member`. The body is read
  under the cap of the worker (`bounded-body.ts`, `413` over it). Every other route of the console
  reads its body with `readJsonObject` of the same file, under the same cap (FRU-506).
- **The two lists of the Members screen are read by the worker, not by the plugin** (FRU-496), after
  the same checks: `list-members` from `AccountStore.membersOf`, a page in the order the members
  joined (`createdAt`, then `id`), with `total` and a search `q` (1 to 100 characters) of the name
  or the address, `ILIKE` with `%`, `_` and `\` escaped, and no accent on either side
  (`normalize(…, NFD)` less the marks U+0300 to U+036F, as `folded` of the console reads the
  invitations: « zoe » finds « Zoé »); `list-invitations` from
  `waitingInvitations`, the `pending` ones that did not end, oldest first. Each answer keeps the
  shape of the plugin's. The plugin's `listMembers` has no order, so a page could repeat a member
  and skip another, and its filter reads `member` only, never a name. Its `listInvitations` reads
  every invitation the workspace ever had and stops at its default of 100 rows: with 100 answered
  invitations, one that waits was not listed. No index was added: `member_organizationId_idx` and
  `invitation_organizationId_idx` take both reads to their workspace (measured on 501 members and
  300 invitations in the PR of FRU-496).
- **Every open route names its workspace in `organizationId`.** No call of the worker reads the
  « active » workspace of a session, and nothing writes one: `createWorkspaceWithPlugin` passes
  `keepCurrentActiveOrganization`. Do not open `set-active`.
- **A path with no rule is closed twice**: `404` from the worker, and `disabledPaths` in the options
  of better-auth, which `authOptions` computes from the endpoints of the plugin as it is installed.
  A later version that adds a route adds it to that list with no change here.
- **A role is written in three places, and each refuses what is not one role of the four**: the
  reader of the field `role` in the rule, the hooks `beforeAddMember`, `beforeUpdateMemberRole` and
  `beforeCreateInvitation` of the plugin (`ROLE_REFUSED`), and `roleOf` of `account-rows.ts`, which
  reads `guest,admin` as no role. The store writes `owner` and nothing else. A new way to write a
  member goes through one of the three hooks, or gets its own.
- **Whoever stops being a member keeps no extension for the workspace**, by two locks.
  `SessionStore.endSessionsOf` ends their chains and spends their codes at once: the hook
  `afterRemoveMember` calls it, `auth-organization.ts` calls it after `leave` (which runs no hook in
  1.7.7), `DELETE /console/workspaces/<id>` calls it for the workspace, and the hook
  `user.delete.after` for an account. Then `/session/refresh` and `/session/pair` read the
  membership (`stillOfTheWorkspace` in `session-routes.ts`), for a removal that called nothing. A new
  way to remove a member calls `endSessionsOf`; the second lock is not a reason to skip it, because
  it acts ten minutes later.
- **A workspace is made and deleted by the routes of the worker**, `POST /console/workspaces` and
  `DELETE /console/workspaces/<id>`. The first calls the plugin in the process, for somebody
  of the cookie. The second does not use
  the plugin, whose deletion is off (`disableOrganizationDeletion`): it revokes the tokens of Linear
  first, and the foreign keys take the rest.
- **A workspace is renamed by a route of the worker too** (FRU-236): `POST /console/workspaces/<id>`
  `{ name }` answers `200 { id, name, role }`, for `manage-workspace` (owner, admin), with the rule
  and the code of the creation (`invalid-name`). It calls `updateOrganization` of the plugin in the
  process, with `{ organizationId, data: { name } }` and nothing else of the request. Opening
  `/organization/update` under a rule of `ORGANIZATION_PATHS` was weighed and left: that route takes
  `data` as an object of four fields, and the rule of a name (one line, 80 characters) is the
  worker's, written once in `workspaceName`. Read in `routes/crud-org.mjs` of 1.7.7: the plugin
  reads the session of the cookie, the member and the permission `organization: update`, which the
  owner and the admin have; a refusal of the plugin there is a `502`, because the worker already
  answered `403` and `404` from its own store. No name is unique, as at the creation. The worker
  proposes no name: the console does.
- **`endSessionsOf` holds every chain of the person before it ends them** (`session-postgres.ts`).
  Without the hold, a refresh in flight leaves a live successor:
  test:`fails on a real server with no hold on the chains of the person`.

### The reasons, and the measurements

Read on better-auth 1.7.7, in `plugins/organization/routes/crud-members.mjs`, `crud-org.mjs` and
`adapter.mjs`; measured in `auth-organization.test.ts`, on PGlite and on PostgreSQL 17.

- **What the plugin registers**: 22 routes with a path, and `addMember` with none (a call in the
  process only). With teams and « dynamic access control » off, it registers no route of a team or
  of a role. 4 had a rule in FRU-149, 10 since FRU-104, and 12 are closed. `organization-paths.ts` says why for each family.
- **`list-members`, `get-full-organization` and `list-invitations` answer `200` to a guest** on
  better-auth alone: the plugin checks that the caller is a member, and no permission. The control
  of test:`does not let a guest read the members or the invitations, on the API` builds an instance
  with nothing closed and asks it.
- **The decision on the members**: a guest does not read them. A guest is a reviewer from outside,
  and the list is the names and the addresses of everybody, the other guests among them. A member
  reads them: it is their team. The action is `read-members` in `RIGHTS`, so changing the decision
  is one line there.
- **What the plugin holds for the last owner** (and the test holds it against a later version): an
  owner who is alone cannot leave, remove themselves or take another role; somebody who is not an
  owner cannot remove an owner, change the role of one, or give that role. The answers are `400` and
  `403` with the codes of the plugin, which the route hands over.
  test:`keeps the last owner: they cannot leave, be removed, or be demoted, by themselves or by an admin`.
- **An admin may remove another admin, and change their role.** The plugin has one permission for
  members, and `RIGHTS` has one action. Nothing here ranks two admins.
- **`leave` runs no hook**, and `remove-member` runs `afterRemoveMember`. So the end of the sessions
  is in two places, each with its test: taking either one away fails
  test:`stops the extension of a member who is removed: no refresh, no site, no code, and the others go on`
  or test:`stops the extension of a member who leaves: no refresh, no site, no code, and the others go on`.
- **The hook runs after the member is removed.** If the store of the sessions fails then, the call
  answers `502` and the member is gone: the second lock ends their session at its next refresh.
  Before the removal, a refresh between the two would leave a live chain for ten minutes more than
  after it.
- **A session whose row names an « active » workspace**: the plugin takes it out when the person
  leaves, and finds the session by its token, through the layer that keeps a digest.
  test:`lets somebody leave whose session names the workspace as its « active » one`.
- **`create` through the plugin wants a slug.** The route gives it the short name it chose with
  `freeSlugFor` (FRU-715); the store, which makes the id itself, chooses it the same way.
- **`beforeCreateOrganization` is not used**: when it answers data, 1.7.7 merges it over the whole
  body of the call, `keepCurrentActiveOrganization` and `userId` included (read in `crud-org.mjs`,
  not measured). The route gives the plugin what it validated, and needs no hook.
- **An invitation with a role that is not one of the four is refused by the plugin itself**
  (`ROLE_NOT_FOUND`), and one with two roles by the hook: test:`keeps an invitation to one role
  too, for the day its route opens`. The route that accepts an invitation runs no `beforeAddMember`
  (read): FRU-104 adds `beforeAcceptInvitation`, which refuses the same.
- **`endSessionsOf` on PostgreSQL, measured on two connections.** A refresh holds the head of its
  chain, writes its successor, and commits. One `UPDATE` that started meanwhile waits for the head,
  then ends the rows it could see when it started: not the successor. With every row of the person
  held first (`FOR UPDATE`, in the order of the tokens, as a rotation holds its two), the refresh
  ends before the hold answers, and the statement that follows reads the successor. A trigger holds
  the successor inside the transaction of the refresh to make the overlap, as for the other races
  of the sessions.
- **No index names a person in `sessions`**, so `endSessionsOf` reads the table. It runs when a
  member is removed, never on a request of the widget.

**Not done here**: a rename of a
workspace (no screen asks for it; `organization: update` stays in the roles), and a membership check
on `GET /feedback`, which would read the accounts on every pin: an access token that was minted
before the removal lives its eleven minutes, and `SECURITY.md` says so.

## The invitations (FRU-104)

An owner or an admin invites an address into a workspace; the person signs in with that address and
joins. Six routes of the organization plugin more, under the rules of the section above.

### The rules, in short

- **The message holds no id and no token.** Its link is `<console>/invitations`, the page that
  lists the invitations of whoever signed in (`list-user-invitations`). Do not put the id of an
  invitation in a link: better-auth gives it to the session of the address only, but a link with an
  id is a link to log, forward and guess at, for nothing.
- **A route of the person is `scope: 'person'`** in `ORGANIZATION_PATHS`: it names no workspace,
  asks no role, and takes only `invitationId`. better-auth reads the address of the session. Never
  give one a field that names an address or a workspace (`email` of `list-user-invitations` is
  refused: better-auth takes it from a call in the process only, and the worker would hand it over).
- **A route that acts on an invitation of a workspace is `ofTheWorkspace: 'invitation'`**: the
  worker reads the workspace of the invitation before better-auth does, and answers `404` when it is
  not the one whose role it read. `cancel-invitation` needs it; a later route on an invitation does too.
- **The worker sends the message, not the plugin** (`sendInvitationEmail` is not set). The route
  asks the plugin first, then counts in one step (`kv.incr`) the window of the workspace for the
  address (`fruitback:invitation:<workspace>:<address>`, 3 in 15 minutes, the numbers of the
  sign-in link), and sends only under it. A call that the plugin refuses spends nothing. **Past the
  window the invitation is kept, no message goes, and the answer says `mailed: false`**: no `429`.
  The window was by address alone, read before the plugin: another workspace closed it, the
  invitation was then not made at all, and the `429` said that the address was invited elsewhere
  (FRU-209). A message that does not leave answers `502`, and the
  invitation waits, to send again with `resend: true`. **Two more windows, of an hour**
  (`mayMail`): 20 messages by account in every workspace together, 40 by workspace. The three are read first, and nothing is counted when one is full: a workspace past its count would otherwise spend the count of each admin who tries. Then each is counted in one step, and the message goes when none came back over.
  The numbers are a guess for a team that invites in one sitting. **The subject is fixed**, and
  `unlinked` in `mail.ts` puts a zero-width space after each `.`, `:`, `/` and `@` of a name in the
  body: a client then makes no link of `https://…`, `www.…` or an address (FRU-209). **A worker with no mailer still invites**
  (decided on FRU-107): the invitation is kept, nothing is sent and nothing is counted, and the
  console shows the link to send by hand. The link is the same `<console>/invitations`, so a link
  sent in a chat is worth exactly the message: nothing without a session of the address.
- **The roles an invitation gives are `INVITED_ROLES`**: `admin`, `member`, and `guest` with the
  sites it names (FRU-250, the section below); `owner` is given by a change of role, by an owner.
- **The language of the message** is the one of the account of the address when it has one, else
  the one of the person who invites.
- **The console** (`invitations.tsx`, `members.tsx`, `home.tsx`): the front door sends somebody who
  has an invitation waiting to `/invitations` before the setup, so the person invited does not make a
  workspace of their own first. `e2e/console-invitation.spec.ts` goes from the message to a note.

### The reasons, and the measurements

Read in `routes/crud-invites.mjs` of 1.7.7; measured in `auth-organization.test.ts`.

- **Accepting runs `beforeAcceptInvitation` and no `beforeAddMember`**, and writes the role of the
  row. So the hook refuses a row with two roles: test:`refuses an invitation whose row holds two
  roles, when it is accepted`.
- **With the ids of the worker (`generateId`), the plugin asks a verified address** to read, accept
  or decline by id. It is written (`requireEmailVerificationOnInvitation: true`): a later default
  changes nothing.
- **`cancel-invitation` finds the workspace from the invitation**, and checks the role of the caller
  there. Without `ofTheWorkspace`, an admin of a workspace would have passed the check of the worker
  in their workspace, and better-auth's check in the other one only if they were an admin there too:
  safe by better-auth alone, but the worker's own check would have read the wrong workspace.
- **The invitations of somebody who no longer invites are cancelled, and refused at the acceptance**
  (FRU-209, `cancelInvitationsOf` and `inviterStillInvites` in `auth-organization.ts`). better-auth
  never reads the inviter again when an invitation is accepted. They are in the route and not in
  the hooks of the plugin: a hook gets no adapter, the pool of `authOptions` is not a `pg` pool on
  PGlite (`pool.query is not a function`, measured), and `leave` runs no hook at all. The route reads
  who was removed, and the new role, in the answer of better-auth. A demotion that keeps
  `manage-members` (admin to owner, owner to admin) cancels nothing.
- **`oneAtATime` runs the calls that change a workspace one after the other, in the process**
  (FRU-209). Not a transaction: the plugin opens its own and takes none from the caller, and a lock
  in the database would need a connection held across the call of better-auth, which has the pool.
  A chain of promises by workspace is what the worker can hold. It is the size of the `Kv`: one
  process. The race of the last owner was found by reading and did not show on PGlite, which has one
  connection; on PostgreSQL 17 it showed at every run without the chain.
- **The end of the extensions is in `beforeRemoveMember`, and again in `afterRemoveMember`**
  (FRU-209). Before, so that a failure removes nobody; after, for a session opened between the two.
  A `500` of better-auth, which is how a hook that throws comes back, is answered `502`.
- **The lists of invitations are rewritten by the route**: an invitation past its end is taken out,
  since the plugin lists it as `pending` until somebody tries it.
- **`mailboxOf` (accounts.ts) is what a window of messages counts**: the address without its
  `+suffix`. Nothing else reads it: the account and the invitation keep the address as written.
- **A second invitation of an address that waits** is refused (`USER_IS_ALREADY_INVITED…`), unless
  `resend`, which moves its end to 7 days from now and sends the message again.
- **What the plugin answers on a resend is the invitation as it was**, with the new end.
- **An invitation past its end** is refused at acceptance (`INVITATION_NOT_FOUND`), and leaves the
  list of the person.
- **Whether a message of an invitation left is kept on it** (FRU-269): `invitation.mailed`, an
  additional field of the plugin (`input: false`), written by the route after it sent or held the
  message (`noteMailed`). `list-invitations` answers it, so « Members » says « Invitation kept »
  after a reload too, with the link to copy on the row. A message that left stays left: a « Resend »
  that sends nothing does not write `false` over `true`. NULL: an invitation kept before.

**Not done here**, from the ticket: a guest limited to one site (FRU-250, the section below),
« Last seen » in the table (nothing records an activity), « My account » (sessions, API keys), the
export of a workspace. The ticket said « the invitation is a pairing code »: with the plugin it is a
row that a session of the address accepts, and the pairing code stays what connects an extension.

## The guest of one site (FRU-250)

Q3 of FRU-230, decided by Mathieu on 2026-10-13: a guest reads and writes on the sites shared with
them, and on no other site of the workspace. `SECURITY.md`, « The guest of one site », says what is
protected; this section says how to change it.

### The rules, in short

- **`AccountStore.reach(workspace, account)` is the one question**: the role and the sites, in one
  statement. `'every'` for a role other than `guest`; for a guest, the ids of `site_shares`.
  `readsSite(reach, site)` answers it, and `readableSites` filters a list. A route that answers a
  thing of one site asks it at the request; a new such route asks it too, and gets its line in
  `guest-site.test.ts` (`ROUTES`), with a planted violation.
- **The read path asks it through `ClientPolicy.sessions.reaches`**, built in `routeFor` for the
  client of the request, and `verifyForClient` asks it of **both** kinds of session: a session of an
  account names no workspace, and a session of a workspace names the workspace and not the site.
  `memberOf` asks it with the site of the picture.
- **The sites of a guest come from their invitation.** `invite-member` reads `sites` (a field the
  rule keeps, `kept`: better-auth 1.7.7 spreads an unknown field of the body into the row it writes),
  checks each one in the workspace, and writes `invitation_sites` after better-auth answers the
  invitation. When that write fails, the invitation is cancelled: a guest who accepted it would read
  nothing. A « Resend » of a guest names the same sites.
- **The acceptance copies them to `site_shares` before better-auth writes the member**
  (`shareBeforeAcceptance`), for the person of the invitation only, while it waits, and when they are
  no member yet. better-auth writes the member in its own transaction, and runs no hook inside it
  (read in `routes/crud-invites.mjs` and `adapter.mjs` of 1.7.7): before is the one place that
  leaves no guest with sites that are not theirs. A share with no member gives nothing, since `reach`
  reads the member first; an acceptance that better-auth refuses removes the rows it wrote, unless
  the person is a member by then. **An acceptance runs alone in the workspace of its invitation**
  (`oneAtATime`): two « Join » of one guest at the same moment wrote and removed the same rows (heavy
  review of #334). A « Resend » writes the sites when better-auth answers another invitation than
  the one that waited (one past its end is replaced). A guest who becomes a member loses the rows.
- **`site_shares` is keyed by the workspace and the account, not by a member id**, because its rows
  are written before the member exists. They go with the site, the workspace and the account (foreign
  keys), and with the person who leaves or is removed (`unshare`, beside the end of their sessions).
- **A guest reads no reference of the tracker.** `hidesTracker` (a session of the workspace whose
  role has no `see-tracker`) and `withoutTracker` put the id of the note in place of the identifier
  and the id of the issue, and drop its address, after the read cache. A visitor is not asked: FRU-84.
- **No change of role makes a guest** (`GIVEN_ROLES`): it would be a guest with no site.

### The reasons, and the measurements

- **One read for each authenticated read of a page.** Before, a session of a workspace read no row
  on `GET /feedback` (« Not done here » of FRU-149 said why: the cost). A guest's token names the
  workspace, so the site must be read at the request, or the token of a guest reaches every site for
  its ten minutes. A session of an account paid it already (FRU-238). It also ends the reads of a
  member who was removed at once.
- **The picture keeps its site** (`screenshots.site_id`, no foreign key, as for its account): one
  sent before FRU-250 has none, and only a role that reads every site reads it.
- **The model takes several sites** (`MAX_GUEST_SITES`, 10); the console names one. Changing the
  sites of a guest after the acceptance is not done: invite again.

## The sign-in of before and the accounts file go (FRU-150)

One way to sign in to the console, better-auth, and one place for the accounts, PostgreSQL. The
ticket removes; it adds no route and no table.

### The rules, in short

- **The console API reads the cookie, and no `Authorization` header.** `callerOf` in
  `console-api.ts` has one branch. A token signed with the key of the worker, the one of an
  extension included, opens nothing under `/console/` (FRU-202 refused it by its `ws`; there is no
  token to tell it from any more).
- **`GET /auth/providers` says `betterAuth` or nothing.** `{}` for a worker with no accounts, or
  with no `FRUITBACK_AUTH_SECRET`. The two booleans of the path of before are gone, so a console of
  before FRU-148 draws no button against this worker.
- **`FRUITBACK_ACCOUNTS_PATH` and `FRUITBACK_GITHUB_OAUTH` are refused at boot, never ignored**
  (`ACCOUNTS_FILE_REFUSED`, `GITHUB_APP_REFUSED` in `env.ts`). The message names what to set and
  `docs/self-hosting.md`. The compose file still hands both to the container, for that reason only:
  a variable that Compose does not pass is one the worker cannot refuse.
- **`FRUITBACK_GOOGLE_OAUTH` needs `FRUITBACK_AUTH_SECRET`**: nothing else reads it.
- **A database with no `FRUITBACK_AUTH_SECRET` is accepted**, and signs nobody in. It is the state of
  the production between switch 1 and switch 2, on the image of before; refusing it here would make
  that state a boot failure on the way back.
- **`accounts-sqlite.fixture.ts` is a test file.** The worker imports it nowhere
  (test:`runs for every implementation the worker exports` leaves it out by name). It stays for two
  jobs: the planted violations of the account conformance are changes to its source, and
  `postgres-copy.test.ts` makes with it the file that `migrate-to-postgres` copies.
  `ACCOUNTS_FILE_VERSION` is in `postgres-copy.ts`, and a test holds it equal to the fixture's.
- **`migrate-to-postgres` stays in the image**: it is how a deployment with an accounts file comes
  to this one.
- **The table `email_links` stays, and nothing reads it.** `createEmailLink` and `spendEmailLink`
  left the `AccountStore`. Dropping the table is a migration, and a migration is not a removal that
  an image of before survives: it goes with the tables of FRU-184.
- **`oauth-client.ts` parses `<client id>:<client secret>`** for the three applications that are
  left (GitHub and Google of better-auth, Linear). `console-cors.ts` holds what `console-routes.ts`
  kept that is not a sign-in: the origin of the console, its CORS, and which paths are the console's.
  `Authorization` is no longer an allowed header of a console route.

### The reasons, and the measurements

- **Refused, not ignored.** A worker that ignored `FRUITBACK_ACCOUNTS_PATH` would start with no
  workspace, and the operator would read the empty console as the accounts lost. A `500` on
  `/health` with the name of the variable is read in a minute:
  test:`refuses the accounts file of before, and says what to set and where to read how (FRU-150)`.
- **The tests of the console API, the connectors, the destinations and the deliveries moved to
  PostgreSQL** (PGlite), with a real sign-in by a link and the cookie: `console-world.fixture.ts`.
  They ran on an accounts file and a token minted by the test. PGlite holds one database per
  process, so a case opens one world.
- **Removed with their subject**: the tests of `console-routes.ts`, `github-oauth.ts` and
  `google-oauth.ts`, the cases of the email links in the two account suites, the case of a worker
  with accounts and no sessions (the sessions are in the same database now), and the one that
  migrated a destination inside an accounts file of an older version.
- **What the production must do before this image** is in `cloud/README.md`, « Switch 3 ».
  No agent ran it on the host.

## The markdown codec, and the file that outlived its name

### The rules, in short

- **`pageQueryTerm` lives beside it**, because the term works only where `buildNoteBlock` writes the
  canonical URL verbatim into the JSON.
- **The prose of a description is written in the team's language, never the reporter's** (FRU-39).
  `FRUITBACK_TEAM_LOCALE` (English by default) reaches the stores through `ClientPolicy.locale`, and
  `TEAM_WORDS` in `markdown-description.ts` holds the words. A description is read where the issues
  are: a note written in Tokyo must not file a Japanese issue into a team that reads English. **The
  locale reaches the prose and never the JSON block**, which is what keeps the round trip true in
  every language — the test runs over several. A value that is not a locale tag is refused at boot; a
  valid tag this build has no words for degrades to English. The note and the name the reporter typed
  are never translated.

### The reasons, and the history

- **`markdown-description.ts` holds "put a note in a markdown body and keep the issue readable"**
  (FRU-30) — `buildIssueTitle`, `buildIssueMetadata`, `buildNoteBlock`, `buildIssueDescription`,
  `parseNoteFromDescription` and `pageQueryTerm`. None of it was ever Linear's; every issue tracker
  worth connecting to stores a markdown body and lets something search it.
- **It is a strategy connectors share, not part of `NoteStore`.** Putting it on the interface would
  have obliged a store that has columns to implement a codec it has no use for — and `sqlite.ts` is
  the standing proof that such a store exists. A connector picks this up; it is not required to.
- **`pageQueryTerm` moved with it, and that is the reason it is a separate point.** The term works
  only because `buildNoteBlock` writes the canonical URL verbatim into the JSON — a property of the
  _writer_, not of any provider. Beside the code that makes it true, it cannot drift from it.
- **The round-trip test travelled with the code rather than being rewritten**, which is what the
  ticket asked for and what makes the move provable: 44 shared tests before, 44 after, and
  `parseNoteFromDescription(buildIssueDescription(note)) === note` is still the same assertion on the
  same fixture.
- **`packages/shared/src/linear.ts` became `issue.ts`, because the name had outlived what it described.** FRU-23 took
  Linear's workflow states out of it, FRU-24 took the words a human reads, and this ticket took the
  codec. What was left — a label, a stage, and the shape of what a read answers — names no
  provider at all. `apps/worker/src/linear.ts` keeps its name: over there, a team really is Linear's.
- **Nothing outside the package had to change**, because every consumer imports through the
  `@fruitback/shared` barrel rather than from a file. That is the property that made the rename cost
  one line in `index.ts`, and it is worth not losing.
- The guard that proves it is `package.test.ts`'s test:`type-checks an import with no special tsconfig`:
  it deletes every `dist`, packs all three packages and type-checks an import with `skipLibCheck`
  **off**, so a renamed file that broke the published declarations fails there rather than in a
  consumer's build.

## The extension's session

### The rules, in short

- **A session is credentials, and credentials are not notes** (FRU-42). `FRUITBACK_SESSION_PATH` is
  its own SQLite file, whatever `FRUITBACK_STORE` says — a worker keeping its notes in Linear still
  keeps its sessions on a disk it owns. A worker with `FRUITBACK_DATABASE_URL` keeps them in that
  database instead, beside its accounts (FRU-142): see _The sessions in PostgreSQL_.
- **Do not reuse `sqlite.ts`'s `connect` for it.** That helper applies the _seeds_ migrations and
  drives `PRAGMA user_version` with them, so a session database opened through it gets `seeds` and
  `comments` tables and two schemas fighting over one counter. `session-sqlite.ts` has its own.
- **The operator names the person; the browser never does.** A pairing code is minted _for_ someone,
  carrying their name, and whoever redeems it gets a session that says so. An extension supplying its
  own name at pairing time is the browser asserting an identity, which is what FRU-9 closed.
- **The access token is an ordinary identity token**, signed with the same key `identity.ts`
  verifies. One verification path in this worker rather than two, and `read: 'authenticated'` accepts
  the extension with no change at all.
- **Pairing codes and refresh tokens are stored as SHA-256 digests.** A copy of the file must not be
  a set of working logins. A test reads the bytes SQLite wrote — the `-wal` file included, because a
  row just written is only there. **This is why a rotation cannot answer the same successor twice**,
  and it is what shaped FRU-61.
- **Every refresh rotates** (FRU-61). A refresh token that never changes is a thirty-day password.
  What retires a predecessor is its **successor being used** — proof the _token holder_ received it,
  never proof of which holder, because a bearer token cannot say — not a clock.
  `ROTATION_GRACE_SECONDS` is the ceiling for an answer that was lost, measured from the **first**
  rotation, and derived from the extension's `REFRESH_MARGIN_MS + RETRY_DELAY_MS` by a test that
  reads them. Inside it the predecessor may be presented repeatedly; each retry replaces the
  successor nobody received, so one successor is live at a time. A token presented after its
  successor was used is a copy: the **whole chain** is revoked, and the caller gets the same `401`
  as for a token that never existed.
- **Rotation is a detection property, not a lifetime cap.** Do not write that a stolen token is
  useful for "at most one cycle" — three places said so and none was true. Whoever presents a bearer
  token is served, and inside the grace each presentation revokes the successor the one before it
  minted — so the **last** presenter keeps the chain and every earlier holder is locked out. Write
  _last_, not _first_: the inverted version shipped into three documents and a test name. What is
  guaranteed is only that the two cannot both keep the session quietly.
  test:`serves whoever presents last inside the grace, until the earlier holder comes back` holds it.
- **The replay test is the chain, not the row**, and `revokeSession` ends the chain. A revoked
  token presented while something in its chain is still live means two parties hold one chain: that
  is the signal, and everything goes. A chain with nothing live left is an ended session and answers
  `gone`. The earlier test — revoked _and_ rotated — missed the case where a thief has the client's
  own successor revoked under it inside the grace, which left the thief refreshing for thirty days.
  The trade is that intercepting one answer in flight now ends the session at will; that capability
  already subsumes the attack. And a log out that revoked only the row it was handed left the
  successor of a lost-answer token live, held by nobody.
- **`rotated_at` marks the first rotation, never the last.** `AND rotated_at IS NULL` on that update
  is the grace being a ceiling: rewritten on every retry it slides, and whoever holds the token
  re-presents it just inside each window for ever.
- **An access token carries the generation of the session it was minted for** (`matches`). Fresh is
  not enough: the popup and the background write the same two areas from separate contexts, so a
  logout can land between a refresh writing the session and the same refresh writing its grant, and
  the orphan was then honoured for its remaining ten minutes — which revoking on the worker does not
  reach. The two writes are not one operation and cannot be, because `chrome.storage` has no
  transaction. It is an opaque id, never the refresh token: copying a credential into the session
  area would undo the split that keeps it out. Absent on both sides compares equal, so an upgrade
  keeps the session it had. Since FRU-64 that case is refused twice — the session the grant names is
  itself stamped with a run that is over — and what the generation still holds on its own is a grant
  and a session that drifted apart **inside** one run, which a partial write leaves behind.
- **One storage key per endpoint, in both areas** (FRU-63). `fruitback:grant:<endpoint>`, joined by
  `fruitback:epoch:<endpoint>` beside the session it dates (FRU-64), and `Area` has `put`/`drop`
  rather than a whole-record `write`. One
  key holding every endpoint made every write a read-modify-write, and the popup and the background
  do not share a lock: two refreshes each read the record and each replaced it, so the later write
  put the earlier one's **spent** token back — a replay, so the worker revokes the chain and the
  reviewer pairs again. A logout in the popup was written away the same way. `refreshOnce` is per
  endpoint and cannot cover this; it is what makes two workers refresh in parallel in the first
  place. A queue in `session.ts` held it inside one context only, and it is gone.
- **A session key names its run too** (FRU-65): `fruitback:session-run:<epoch>:<endpoint>`. A
  refresh writes the run it read, so a logout and a new pairing inside its window keep the pairing.
  `put` removes the runs of its endpoint that its snapshot shows as over. That is safe because an
  epoch never comes back and a key written after the snapshot is not in it. A refresh that answers
  `401` ends only the run it spent, while that run holds the token it spent, and mints no epoch: an
  epoch would end the pairing. The grant keeps one key per endpoint, so a lost race costs the pairing
  one refresh.
- **The endpoint is the rest of a key after its prefix, colons included.** An endpoint is a URL a
  reviewer typed, so `https://a.test/x:session:y` is legal and splitting on the separator files the
  entry under a worker nobody is paired with. The epoch in a session key is encoded with
  `encodeURIComponent`, which writes no colon, so the first colon after the prefix ends it.
- **The upgrade runs once per context and everything waits on it.** `splitLegacyRecord` takes one
  `get(null)` snapshot, writes only the endpoints with no key of their own, then removes the legacy
  key. `moveToRunKeys` then moves each key per endpoint to its run, the same way. Both go in
  that order, so a failure between the two leaves the credentials readable rather than gone.
  A `drop` that did not wait would remove a key not written yet and the upgrade would put the session
  back: **a logout that does not stick**, the defect the ticket is named after.
- **An upgrade that fails keeps the gate shut**, so every operation rejects. Releasing it is the
  quiet half of the same fact: a read answers that the reviewer is paired with nobody while a live
  credential sits under the legacy key. `upgradeAreas` marks its own rejection seen — an unhandled
  one stops a service worker — and still rejects for whoever waits on it.
- **`session-storage.ts` holds the keys, the `Area` factory, the upgrade and the wiring, behind a
  `StorageArea` seam**, so `node --test` reaches all of it. `session-browser.ts` is left binding
  `browser` and `fetch`. Same split as `bridge.ts`. **`createStoredSessions` is the only assembly**,
  which is what lets a test drive two `Sessions` over one storage — the popup and the background, as
  they really are — rather than over two fakes that cannot reach each other. A fake `Area` answers
  from what a test put in it, so a value the parser drops on the way out of real storage is invisible
  to it: `parseStoredSession` silently dropping the epoch is the defect that found this.
- **The epoch is read inside the sessions area, from the same snapshot as the session** — a call site
  cannot forget to ask, and no logout can land between the two halves of the comparison.
- **One refresh in flight per endpoint** (`refreshOnce` in the extension's `session.ts`). Two callers
  spending the same token is a lockout, not a wasted request: the worker treats the second as a
  retry inside the grace, revokes the first successor, and whichever answer lands last can leave the
  extension holding a revoked token. `background.ts` serialises the **alarm** only — the relay
  calls `ensureAccess` directly, and the widget has a read and a write in flight in the ordinary
  case. The lock is in `session.ts` and not the entrypoint, for the reason `bridge.ts` gives.
- **A `200` from `/session/refresh` with no `refreshToken` is not a success.** Taking it leaves a
  spent token in storage under a working access token, and the session dies when the grace runs out
  with nothing to explain it. Both call sites require the field; `parseIssued` stays tolerant.
- **`session-routes.ts` builds the refresh answer field by field, so `refreshToken` has to be named there.**
  Leaving it out is what the route would do by default: the rotation works, the store holds the
  successor, and the client keeps sending a token the worker retired. `tsc` cannot see it and the
  extension's tests cannot either — they fake the worker. `session-routes.test.ts` asserts the body.
- **Minting a code is a command, not a route** (`node server.mjs pair --subject …`, and
  `server.mjs` because the image copies the bundle and no source). An endpoint
  would need an admin credential of its own and would stay reachable for ever; a command is reachable
  by whoever already sets the secrets.
- **Forgetting a reporter is a command too** (FRU-85): `node server.mjs forget --email … [--dry-run]`.
  It lists before it says what it did, because a typed address is a claim. Only a store that holds
  its rows implements `forget`; a tracker store is refused with where to delete instead.
  **`--name` only lists and `--id` deletes** (FRU-111): the widget asks for no address since FRU-91,
  and a name is a weaker claim than an address. One selector in a command, and one identifier that
  names no note stops the deletion of the others.
  `node:sqlite` turns foreign keys **on** by default, so deleting the pragma in `connect` is an
  equivalent mutant: test the cascade with the pragma set to `OFF`.
- **An extension origin is exempt from `ALLOWED_ORIGINS`, on every route** (FRU-42, widened by
  FRU-57). That list names client _sites_; an extension's origin carries an id that differs between
  an unpacked build and a store build, so an operator cannot put it there. Measured: an MV3 service
  worker posting JSON sends `chrome-extension://<id>` and triggers a preflight, and both answered
  `403`. The `/session/` routes needed it first; the relay then called `/feedback` the same way.
  **`isExtensionOrigin` is one predicate in `cors.ts` that both gates ask** — `resolveCors` and
  `resolveClient` — because two copies of this rule would drift apart in silence. It is a list of
  schemes rather than "not http", so everything else falls through to the allowlist. It grants an
  extension what a caller with no `Origin` already has, and `read: 'authenticated'` is still what
  decides who may read.
- **`checkRateLimit` runs above the path dispatch**, so a route added later is metered by default. It
  used to sit below the `404`, which would have left `/session/pair` an unmetered guessing oracle.
  `/health` stays free — a readiness probe that can be rate-limited takes the container out.
- **Three boot refusals, all loud rather than silent.** A session path with no
  `FRUITBACK_IDENTITY_SECRET` mints nothing; a session path with a client map in which no client
  declares a `workspace` mints tokens no client accepts; a client whose own key is the worker key
  would verify every session token as its own. The last two went with the session file (FRU-226),
  and the first one now names the database.
- **A session belongs to one workspace, and the `ws` claim is what separates them** (FRU-95). Every
  session token of every workspace is signed with the one worker key, so the signature proves
  nothing about the workspace. `verifyForClient` compares `ws` with the client's `workspace` after
  the signature, on the read and on the write. `pair --workspace` names it, and it travels through
  every rotation.
- **With `FRUITBACK_DATABASE_URL` (FRU-141), the sites are the clients**
  (FRU-96). `withSites` in `request-context.ts` gives the configuration two reads of the accounts:
  `clientNamed`, the site that a request names, and `servesOrigin`, whether a site has the origin
  of the page (FRU-495). `routeFor` makes a client map of the one site, and `resolveClient`, CORS
  and the `ws` check run unchanged. **An empty map stays empty**: an unknown site is `{}`, never
  `undefined`, which would make it a single-client worker that answers every page. `accounts.ts`
  holds the roles, and `can(role, action)` is the one table of who does what. The boot log says so
  too: `readExposureNotice` does not read a worker with accounts as « one client, public », which is
  what it printed on the first day of the Cloud (FRU-116).
- **Signing in to the console is better-auth's, and ends in no pairing code** (FRU-98, then
  FRU-147 and FRU-150). Until FRU-150 `/auth/email` and `/auth/email/redeem` made a session like the
  one of an extension, with a refresh token in an `HttpOnly` cookie on `/console/session`. They are
  gone. `consoleCors` (`console-cors.ts`) answers `FRUITBACK_CONSOLE_URL` and no other origin.
  `mail.ts` is the seam, Scaleway Transactional Email over HTTP the one implementation.
- **A workspace connects its own tracker, and a site chooses where its notes go** (FRU-121).
  `connectors.ts` wraps the worker's store: a client with no `connector` uses it as before, a client
  with one uses a Linear store built from the key of that connector. `clientOf` puts the connector and
  the team on the client entry, so the Linear store routes as it always did. **A connector that cannot
  be used is a store that is down (`502`), never a fall back**: a note in the worker's own store would
  be invisible to the team. The key is sealed by `secrets.ts` with `FRUITBACK_SECRETS_KEY`, and no
  route answers it. The workspace of the client is compared with the workspace of the connector at the
  request too, because the row of a site is only a row.
- **A workspace connects Linear with OAuth where the worker has the application** (FRU-134).
  `linear-oauth.ts`: the console gets a ticket with its token and sends the browser to
  `/auth/linear/start`; a navigation carries no `Authorization`, so the ticket says who starts, once.
  The `state` is bound to the browser by a `SameSite=Lax` cookie, like GitHub's: without it, somebody
  could get a victim's consent on their own `state`, and the victim's Linear would land in their
  workspace. **A Linear connector keeps a key or a pair of tokens**, and `linearAuthorization` is the
  one way to the header: it refreshes a token near its end, one refresh at a time for a pair,
  and writes the new pair before it uses it. A personal key goes raw, a token goes with `Bearer`.
  The connector is named `Linear OAuth · <workspace>`, and the console reads that prefix.
- **A pair of Linear tokens belongs to the workspace of Linear, not to the connector** (FRU-633).
  Linear keeps one installation of the application for each of its workspaces, and a consent replaces
  its pair. Measured on Fruitback Cloud on 2026-11-13: a connector made in a second workspace of
  Fruitback ended the first one, whose refresh token then answered `invalid_grant` 20 days before its
  end. Each pair now holds the id of its workspace of Linear, and the column `linear_organization`
  finds the connectors that share it. `shareLinearPair` writes a refreshed or consented pair to all of
  them, the lock of a refresh is per workspace of Linear, and `revokeLinear` revokes only when no
  connector holds the pair. `POST …/connectors/<id>/reconnect` (the console) and
  `POST /session/sources/reconnect` (the popup) start a consent for one connector,
  which keeps its id, so its sites keep their places. A « Connect » for a workspace of Linear that this
  workspace already holds brings the connector of before back, and makes no second one. A connector
  of before FRU-633 says its workspace of Linear only while its pair works:
  `placeConnectorsOfBefore` asks each one before a code is exchanged, because the exchange ends the
  pair. A dead one is matched by its label, which is named after its workspace of Linear.
- **A connector can be an address that only receives** (FRU-122). `rest` is no store: the note is
  kept in the worker's own store first, then `receivingStore` puts a row in `deliveries`, and the
  server's loop (`deliverPending`, every 15 seconds, one pass at a time) posts the rows that are due.
  **The attempts of a pass run together**, and one deadline covers a whole exchange: the `timeout` of
  a Node request is an idle time, which a receiver that sends a byte now and then never reaches.
  **The widget is answered when the note is kept**, and a queue that refuses the row is logged and
  does not fail the request: a `502` there would keep the note twice. A row goes when its note
  arrived, so the table holds what is late or given up.
- **`rest-send.ts` checks the address when the socket resolves it**, through the `lookup` of the
  request. A check before the request is passed by a name that answers twice. `isPublicAddress`
  refuses the private, link-local and mesh ranges, and one internal answer refuses the name. The
  sender takes `request`, `lookup` and `allows` as seams, so the tests reach the real code on a
  local socket: the production sender, given the same local server, must refuse it.
- **`docs/rest-connector.md` is a contract**, and `rest-connector.test.ts` holds its waits, its
  timeout, its headers, its body and its `openssl` example to the code. A `Destination` has a team
  for a tracker and none for an address, and `destinationOf` asks the kind of the connector.
- **An e-mail is written in the language of its reader** (FRU-119). An account holds a `locale`: the
  browser that opened its first link, then what the person chose (`POST /console/me/locale`). A later
  sign-in from another browser does not change it. For a mail, the account's language wins, then the
  console that asked, then `Accept-Language`, then English. `readLocaleTag` parses every one with
  `Intl.Locale`: a value from a browser is never kept as typed.
- **GitHub names the person, never the browser** (FRU-97). The worker's own `github-oauth.ts` did it
  until FRU-150; better-auth does it since (FRU-147), and the account is still an address GitHub
  verified. `FRUITBACK_PUBLIC_URL` is the callback's base: behind the proxy the worker sees only
  `http://`.
- **The store of a connector is built for the request, and nothing is kept between two** (FRU-102).
  A map of the stores existed, under a `WeakMap` by the object of the accounts. A request makes a new
  object of the accounts, so the map never found anything, while its comment said that a key was
  opened once. A cache that worked would hold the key of each tracker in the clear for the life of
  the process. A connector whose store costs something to build (GitHub mints a token) must bring
  its own cache, with a way out. `connector-stores.test.ts` holds two workspaces with two trackers,
  and it fails when one store serves the whole process.
- **A connector that its tracker refuses says « Needs attention »** (FRU-102). `connector-health.ts`:
  `watchedStore` notes on the connector what each call through it answered, and the console draws the
  state from that field, with what to do. **Only a refusal is kept**: a key that is refused, a key
  that may not do this, a connection that Linear ended. A tracker that is down answers `502` too, and
  nobody of the workspace can fix it. The first call that the tracker answers clears the state.
  **Keeping the state never changes the answer**: the note exists when it runs, and an error there
  would have the widget send the note again.
- **A place that the tracker refuses is kept on the destination, not on the connector** (FRU-640).
  A connector serves several sites, and one place that is gone says nothing of the others. Measured
  on 2026-11-19: Linear answers status 200 and `INPUT_ERROR` for a team or a project that is gone, and
  for a project that moved to another team. A bad label is `INPUT_ERROR` too, so after one
  `writtenToPlace` asks Linear for the place (`readLinearPlaces`). Only a place that Linear does not
  find is `PlaceUnavailable`. The route then:
  - writes the reason of Linear in the log, never in the answer;
  - keeps `place-gone` on the row of `site_destinations`, which the console shows. A note that
    arrives there clears it, and a new list of destinations writes rows with no trouble;
  - answers `502 destination-unavailable`, with `help` and `for`. A member who sees the tracker gets
    the page of the site in the console. Anybody else gets `fruitback.com/note-not-sent`, in the
    language of the note. A widget of before reads a `502` and keeps the note.

  Any other `StoreError` of a note is written in the log too, with its site.

- **A delivery that comes back to a worker is refused by its header, not by its host** (FRU-133).
  `handleRequest` answers `508` to every request that carries `X-Fruitback-Delivery`, before the
  readiness probe: `/health` answered 200 to a delivery, and the sender counted the note as arrived.
  A list of the worker's own hosts was not taken: another name on the same IP passes it. `deliverDue`
  gives up on a `508` at once, with `LOOP_ERROR` for the console. **That answer is above the rate
  limit, and not metered, on purpose**: it reads no configuration, no `Kv` and no provider, and below
  the limit a loop would get `429`, which the sender tries again seven times.
- **Google signs a person in like GitHub** (FRU-135), through better-auth since FRU-147;
  `oauth-sign-in.ts`, which held the steps of both, went with FRU-150. Google's address is used only
  when `email_verified` is `true`. **The console asks `GET /auth/providers` before it draws a button**: a button for a
  provider the worker does not have leads to a `404`. The build argument of FRU-97 still turns
  GitHub on at once.

### The reasons, and the history

- **The reviewer is not a visitor who typed a name** (FRU-42). FRU-9 defined `reporter.verified`
  and left nothing able to set it on this side: a client site could mint an identity token, and the
  extension could not. A session is what finally makes that flag the worker's own word.
- **The operator vouches, and the code carries who for.** A pairing code is minted _for_ Alice, with
  her name and address in it. The alternative — the extension supplying a name at pairing time — is
  the browser asserting an identity again, which is the hole FRU-9 was written to close. It was
  rejected for that reason and not on ergonomics.
- **The access token is an ordinary identity token, and that is the whole economy of the design.**
  `identity.ts` already mints and verifies HS256 JWTs, and both request paths already check them. A
  session that mints the same shape adds no second verification path, and `read: 'authenticated'`
  (FRU-40) started accepting the extension with no change to a single line of the read path.
- **Rotation was refused once, and then built** (FRU-61). It needs a grace for the answer that never
  arrives, and until FRU-60 there was no client half to measure that against. There is now, and the
  measurement changed the design — see _Rotation, and the grace that is not a clock_ below.
- **No OAuth, no identity provider, no user table.** Every decision leans on "one administrator, one
  container, no third party". An authentication flow assuming an identity provider makes the project
  unselfhostable in practice, which is the one thing this store was added to avoid.

- **The site allowlist does not reach these routes, and that is a decision rather than an oversight.**
  `ALLOWED_ORIGINS` lists the client sites the widget is embedded on. An extension is not one: its
  origin is `chrome-extension://<id>`, and that id changes when an unpacked build becomes a store
  build — so an operator who listed it would find pairing broken on the day they published. Probed
  against this worker before `openCors` was written: with a normal allowlist, the POST answered
  `403 origin-not-allowed` and so did the preflight. What makes the exemption safe is that these
  three routes carry no ambient authority at all — there is no cookie to ride on, the pairing code is
  a secret the caller must already hold, and the refresh token lives where no page can read it. The
  rate limiter is what stops the pairing endpoint being guessed at.

### What review found, and what it narrowed

- **The redemption is one transaction, not one statement.** Marking the code spent and then failing
  to insert the session — a full volume, a locked file — burns the only code the reviewer has, and
  the retry answers `code-spent-or-expired`, which is true and useless. Unlike the atomicity of the
  spend, this guard _is_ observable: the test makes the insert collide on `sessions.token_hash`,
  which is a real failure inside the transaction rather than a raced one.
- **A row is parsed, never trusted — and SQLite narrows what can arrive.** The first version of that
  test asserted an integer `subject`, and it failed: the column has `TEXT` affinity, so `42` comes
  back as `"42.0"` and never reaches the guard as a non-string. Measured. What does reach it is a
  **BLOB**, which keeps its type, and an empty string, which `NOT NULL` holds quite happily. The
  guard is right; the example behind it was not.
- **The body cap was defeated twice over in one line.** `request.text()` buffers the whole upload
  before anything is measured, and `.length` counts UTF-16 units rather than bytes — so a multibyte
  body passed a cap it had already crossed. `readBoundedText` already existed on the feedback path
  and does both correctly; the session handler had quietly reimplemented a weaker version of it.
- **A session store that cannot be opened raises `StoreError` now.** It threw a plain `Error`, which
  `handleSession` had nothing to map, so a missing volume became a bare `500` with no CORS headers —
  unreadable by the extension, and indistinguishable from a bug.
- **`node src/main.ts pair` is a command nobody can run.** The image copies `dist/server.mjs` and no
  source at all, so the documented path fails with a missing file. `node server.mjs pair` is the
  spelling, checked by running it against a real build. The whole argument for minting being a
  command rather than a route rests on that command existing.
- **An unknown flag is refused.** `--emali alice@acme.dev` minted a code whose session carried no
  address, and the operator had no way to know.

### What the tests hold, and one they could not

- **Revocation is mutation-tested.** `findSession` is gone since FRU-61 — every read of a session
  rotates it, so there is no lookup beside `rotateSession`. Dropping `revoked_at IS NULL` from
  `revoke` still fails test:`revokes on the worker, so the refresh token stops working everywhere`, and
  dropping the chain revocation from `revokeSession` fails test:`ends the whole chain on log out, not only
  the token it was handed` and test:`ends a chain from any link, including the token nobody is holding`,
  and not inheriting `root_hash` on the successor fails nine tests at once.
- **The CORS exemption is mutation-tested.** Replacing `openCors` with the ordinary `resolveCors`
  fails both test:`answers an extension origin that is on no allowlist` and test:`lets the preflight through,
  or the POST never happens`. What says the exemption is not a hole in the gate is
  test:`leaves the allowlist in force on /feedback for sites, and admits the extension`: an ordinary site
  origin that is on no allowlist is still refused there.
  - Two of those three names were quoted here **truncated**, and the second was quoted with a
    sentence that had stopped being true. The exemption was scoped to `/session/` when this was
    written; FRU-57 widened it to every route, because the relay calls `/feedback` from the service
    worker. The test was renamed to say so and this paragraph was not. Found while fixing a third
    stale test name a reviewer caught on this ticket — `grep` for a quoted name is the check, and
    nothing runs it.
- **The rate-limit move is mutation-tested.** Putting `checkRateLimit` back below the path dispatch —
  where it sat before this ticket — fails test:`meters the pairing endpoint, not only /feedback`. The
  unknown-path test stays green under that mutation, because it guards a different ordering.
- **Nothing on the SQLite store can prove the redeem is atomic.** `redeemPairing` marks the code
  spent in one `UPDATE ... WHERE redeemed_at IS NULL` and acts on `changes === 1`, which is right for
  two workers on one volume or an asynchronous driver. But `DatabaseSync` is synchronous and the
  store awaits nothing between its read and its write, so two redemptions cannot interleave here
  however they are scheduled: a `Promise.all` over three of them passes against a read-then-write
  store too. Measured. The first concurrency test claimed to guard this on SQLite and was deleted.
  The case is back in the conformance suite (FRU-140), for a store that waits, and it says what it
  proves: test:`gives one session to two reviewers who redeem one code at the same moment` passes on
  SQLite whatever the store does, and its control is a store that reads, waits, then writes.
- **The digest guard reads the `-wal` file too.** A row just written is in `sessions.db-wal` and
  nowhere else, so a check that read only the `.db` would pass against a store writing codes in the
  clear. Same trap as the note store's backup note, arriving from the other side.

### What this deliberately does not do

The extension half — `chrome.storage.local` for the refresh token, `chrome.storage.session` for the
short access token, and the background refresh — is **not** here. The two halves have different
verification stories: this one is fully covered by `node --test`, and the other needs a real Chromium
with an extension loaded, which FRU-45 exists to build and which does not exist yet. Shipping them
together would let the half nobody can test ride in on the half that is.

Per-client session minting was absent for a stated reason rather than an accidental one: a session
signed with the worker-wide key, and a worker with `FRUITBACK_CLIENTS` ignored that key. The pair was
refused at boot instead of shipping a feature that paired successfully and then answered `401` to
everything. FRU-95 lifted it, below.

## The first administrator, with no e-mail and no provider (FRU-221)

### The rules, in short

- **`FRUITBACK_FIRST_ADMIN=<address>` and `admin-link --email <address>` make the sign-in link of
  an e-mail, and send it nowhere.** `first-admin.ts` holds it. `sendLinkThrough` of `auth.ts` asks
  better-auth for the token, as the route of the e-mail does, and the token is handed to a function
  in place of a mailer. The link opens the sign-in page of the console, and the person goes on
  through the setup: no screen of its own, and no route.
- **The log writes a link only while no workspace has an owner. The command also makes one for an
  owner**, who lost their session on an instance with no e-mail: a session of the console lives
  seven days, and nothing else would let them back in. It refuses any other address. Arbitrated on
  2026-10-13 on delegation of Mathieu, and to be confirmed by him.
- **« No owner » and not « no account ».** A person who opened the link and closed the browser
  before the workspace was made is an account that owns nothing: the instance is still empty, and
  the next start writes a link again.
- **A link is marked in the `Kv`, by the digest of its token**: its kind (`first` or `owner`), its
  address and its moment. One more key holds the digest of the one link that may be spent. The `Kv`
  of a worker with a database is in that database, so the replicas share the marks.
- **The route that spends a link reads the mark first** (`redeemLink` of `auth-routes.ts`): a link
  with no mark is the link of an e-mail. A link with a mark is spent only when it is the current
  one, less than ten minutes old, and still allowed: no owner yet for `first`, still an owner for
  `owner`.
- **A mark is never removed, and outlives the link.** This is the rule that the tests found: see
  the reasons.
- **`FRUITBACK_FIRST_REVIEWER` stays refused on a worker with workspaces**, as before: a session of
  such a worker names a workspace, and the variable names none. Once the database is required
  (FRU-225) it has no valid configuration left, and its code went with the SQLite sessions (FRU-226). The
  first reviewer of an instance with accounts is paired from the console, or with `pair --workspace`.

### The reasons, and what was measured

- **A link whose mark is gone is the link of an e-mail, and would be spent with no check.** Two
  versions of this code had that hole, and a test found each. The mark first lived ten minutes,
  where better-auth keeps the link fifteen: an eleven-minute-old link signed in. The mark then was
  taken away when a link was refused, and better-auth, which had not been asked, still held the
  link: the second try signed in. So the mark holds the moment of the link and lives twice as long
  as the link, and a link that is spent or refused keeps a mark that says « ended ». A mark that
  cannot be read refuses too.
- **Two replicas.** Both find no owner. `Kv.incr` on one key counts the starts of a window, and the
  first one writes the link: the other says that one was written, and where to look. A worker that
  starts again inside the window writes that line too, and the command gives a link at once.
- **The command writes in the log of the worker through `/proc/1/fd/1`.** A process started with
  `docker exec` writes on the terminal of whoever started it. The log of a container is the output
  of its first process, and Linux gives that a path. Where the path is not there, the command says
  that nothing in the log tells of the link. Measured in the image: see the pull request.
- **The console says to ask for a link** when the worker signs people in and has no mail and no
  provider (`betterAuth` with the three `false`), in place of a form whose link is never sent.
- **Played backwards**: see the pull request for each check that was taken away and the tests that
  then fail.

## The administrator of the instance (FRU-261)

Mathieu, 2026-10-18 (FRU-260): « le premier compte utilisateur est forcèment admin lors de sa
création sur l'interface, géré par better-auth avec le flag admin en base ». No list of
administrators in the environment. The Cloud has the same administration: no « `404` for everyone on
the Cloud ». Each read of an administrator in a workspace they are not a member of is traced, and
its owners see it (D2). No OAuth key in any answer (D4).

### The rules, in short

- **The flag is `role` of `user`, the column of the admin plugin of better-auth, and the plugin is
  not mounted.** `auth-schema.ts` keeps its four columns of `user` (`role`, `banned`, `banReason`,
  `banExpires`), and `authOptions` declares them as additional fields, with `input: false`, exactly as
  the plugin of 1.7.7 declares them (test:`keeps the four columns of the admin plugin on user, as the plugin declares them (FRU-261)`).
  `admin` is in `REFUSED_PLUGINS`. A later lot can mount the plugin on this schema; it then adds
  `session.impersonatedBy`, the fifth column of the plugin, which is not here.
- **The administrator is `role = 'admin'` and not banned**, read by `isInstanceAdmin` of the store of
  the accounts at each call. A list of roles (`admin,user`) is none, as `roleOf` reads a member.
- **A trigger of the database makes the first account the administrator**: `fruitback_first_admin`,
  `BEFORE INSERT ON "user"`, in `0016_first_admin`. A new account gets the role when the table of
  accounts is empty, in the statement that creates it. **Every way an account is made goes through it**: better-auth (a
  link, GitHub, Google, the link of `FRUITBACK_FIRST_ADMIN`) and `signIn` of the store.
- **The migration gives the role to the oldest account** (the least `createdAt`, then the least id)
  of a database that has accounts and no administrator: on the Cloud, the account of Mathieu.
- **The guard is `instanceAdminOf` of `console-api.ts`**: the cookie of the console, then the role in
  the database, at each call. `handleInstanceAdmin` asks it before it reads `ADMIN_ROUTES`, for every
  path under `/console/admin`, known or not, and whatever the method. Every other caller gets `404`.
- **Six reads, and ten writes** (FRU-280 to FRU-285): `instance`, `workspaces` (`q`, `show` of `all`,
  `attention`, `empty`, `suspended`), `workspaces/<id>`, `users` (`q`, `show` of `all`, `admins`, `alone`),
  `notes` (FRU-272) and `actions` (FRU-280). The writes are the role of administrator, the
  suspension of an account, the suspension of a workspace, its deletion and the five writes in a
  workspace, below. A list answers 100 rows at most and its `total`; `notes` pages like the notes of a
  workspace. `/console/me` answers `instanceAdmin`.
- **The trace is `admin_reads`**: one row for each workspace a read names, when the administrator is
  not a member of it, written in one statement before the answer leaves. A failed write fails the
  read: `502` when the database does not answer, `500` when it refuses the row. `GET /console/workspaces/<id>/admin-reads` answers the 200 newest rows to an owner.
- **The policy of sign-up is `signUpPolicyOf` of `instance-admin.ts`**: the value of
  `FRUITBACK_SIGN_UP` (FRU-278), with the name of the variable. `GET /console/admin/instance` answers
  what it says.

### The reasons, and what was measured

- **Why no plugin.** The admin plugin of 1.7.7 serves fifteen routes under `/admin/`: among them
  `impersonate-user`, `create-user`, `set-user-password`, `set-role`, `ban-user` and `remove-user`.
  Mounting it and closing them one by one makes every route of a later version open until somebody
  closes it; not mounting it leaves nothing to close. And its hook writes `role: 'user'` on every new
  account, over the rule of the first administrator. Each of its routes answers `404`, through the
  worker and to better-auth itself: test:`closes every route of the admin plugin of better-auth, which the worker does not mount`.
- **Why a trigger, and not a hook of better-auth.** A hook of better-auth runs before its insert, in
  another statement and often on another connection: two first sign-ins both read « no administrator ».
  Only the database sees both inserts. The trigger takes `pg_advisory_xact_lock` when it sees no
  administrator, and asks again: the second insert waits for the first transaction, and its next
  statement reads what the first committed. **This holds in READ COMMITTED**, the isolation of every
  writer of `user`; under REPEATABLE READ the second would read its old snapshot. A unique partial
  index was not taken: it would forbid the second administrator that FRU-280 names.
  test:`makes one administrator: the second account waits for the first to commit`, and
  test:`makes two administrators without the lock of the trigger` is its control: the same function
  with no lock gives two (measured on PostgreSQL 17).
- **`SET search_path FROM CURRENT`**: the function reads `"user"` in the schema of the migration,
  the schema of the worker (FRU-219), whatever the search path of the connection that inserts.
- **Only the first account becomes the administrator**, never a later one, also if no account has the
  role. The ticket said « if no admin exists yet », and the first version read it as at any time: a
  role set to `NULL`, `Admin` or `admin,user` then gave the instance to the next person who signed up
  (measured by a review on a worker, FRU-261). The decision of Mathieu says « le premier compte ». An
  instance with no administrator gets one from its operator in the database, and FRU-280 refuses
  to take the role from the last one. A table of accounts emptied again gives the role to the next
  account: the route that deletes an account (FRU-285) keeps the last administrator and the one who
  asks, and a mark that the instance was set up once was not taken.
  test:`gives the role to no later account, after the role is taken away or written another way`.
- **The trace is written by the worker, before the answer.** « Each read is traced » is a promise
  only if a read cannot leave without its row. It traces nothing that the operator does in the
  database itself: the trace is of the console.
- **A `BIGINT` is read through the schema**, as in every store: the connectors and the rows of the
  trace. The raw statements of `instance-admin-postgres.ts` count, and read a `timestamptz` of
  better-auth as milliseconds. test:`reads the instants of a connector and of a trace as the numbers that were written`
  holds both past 2^32 on a real server.
- **The source names a path of the administrator in `instance-admin.ts` only**:
  test:`names every path of the administrator in the table that the guard reads, and nowhere else`
  fails on a route written elsewhere, which could skip the guard.

### What it does not do

- No write but the role (FRU-280), the suspension of an account (FRU-281), the suspension of a
  workspace (FRU-282), its deletion (FRU-284), the writes in a workspace (FRU-283) and the deletion
  of an account (FRU-285). The suspension of an account writes `banned`, and
  empties `banReason` and `banExpires`.
- No note: the index, the excerpt and the text are FRU-272. No screen of the console.
- `lastSentAt` of the mail is of this process: another replica has its own.

## An administrator names and removes an administrator (FRU-280)

Mathieu, 2026-10-19: « Oui, sauf le dernier ».

### The rules, in short

- **`POST /console/admin/users/<id>/instance-admin`, body `{ admin: true | false }`**, behind
  `instanceAdminOf`, in `ADMIN_WRITE_ROUTES` of `instance-admin.ts`. `200 { user: { id, instanceAdmin }, changed }`.
  A body that is not this answers `400 invalid-admin`, an account that does not exist `404 not-found`.
- **Two refusals, each a `409` with its code**: `self-removal` when `admin: false` names the caller,
  also when another administrator stays, and `last-admin` when the account is the last administrator.
  The caller is checked first: a sole administrator who removes themselves gets `self-removal`.
- **No change, no row.** `admin: true` on an account whose `role` is `admin`, or `admin: false` on
  an account whose role is not, answers `200` with `changed: false` and writes nothing. A banned account
  whose role is `admin` keeps its ban: the route writes `role` only.
- **One transaction, under the lock of `0016_first_admin`** (`setInstanceAdmin` of
  `instance-admin-postgres.ts`). The lock comes first. Then, in this order: the target exists, it is
  not the caller, the role changes, the target is not the last administrator, the caller is still an
  administrator (`404` if not), the write of `role`, and the row of the action.
- **The trace is `admin_actions`**: `id`, `at`, `actor_account_id` and `actor_email`, `action`
  (`admin-named`, `admin-removed`), `target_account_id` and `target_email`, `workspace_id` (empty
  for an action on the instance), and `detail` (JSON, empty for these two). It is written in the
  transaction of the change. `GET /console/admin/actions` answers the 200 newest rows to an
  administrator, and traces the workspaces its rows name, as every list.
- **The guard reads the role at each call**, so a removed administrator is refused at the next one,
  with the session still open.

### The reasons, and what was measured

- **Why a lock, and not a check then a write.** Two administrators who remove each other both count
  two administrators, then both write: the instance has none. Only the database sees both. The lock
  makes the second wait until the first commits, and in READ COMMITTED its next statement counts one.
  The key is the one of the trigger: a change of the role also waits for the first account.
  test:`removes one of them: the other gets « last-admin », and one administrator stays` holds the
  table of the actions with a third connection, so both removals reach their last statement before
  either commits. Without the lock the same test leaves no administrator (measured on PostgreSQL 18).
- **Why the caller is checked after the last administrator.** The guard read the role before the
  transaction. Of three administrators, A removes B while B removes C: B must not succeed with a role
  that A took away a moment before, so the transaction reads it again. Of two who remove each other,
  the second gets `last-admin` and not `404`, because that is the reason the console can explain.
- **Why a table of its own, and not `admin_reads`.** A read names one workspace, and its row goes
  with it. An action can name no workspace (this one), names a person, and must stay after the
  workspace goes (a later deletion). The owners of a workspace read the rows that name it beside the
  reads, by `admin_actions_by_workspace`: since FRU-281 a suspension names each workspace of its
  account.
- **Why no row for a call that changes nothing.** Two clicks on « Name administrator » are one
  action. The trace says what changed, and a row for nothing would make « who did it » ambiguous.
- **Why `self-removal`.** An administrator who removes themselves by mistake has no way back in the
  console. Another administrator removes them.

## An administrator suspends and restores an account (FRU-281)

D3 of FRU-260, decided on 2026-10-19 in FRU-274: a suspended account signs in by no way, and its
sessions end. A restored account signs in again, and its old sessions stay ended.

### The rules, in short

- **`POST /console/admin/users/<id>/suspension`, body `{ suspended: true | false }`**, behind
  `instanceAdminOf`, in `ADMIN_WRITE_ROUTES`. `200 { user: { id, suspended }, changed }`. A body
  that is not this answers `400 invalid-suspended`, an account that does not exist `404 not-found`.
- **Two refusals, each a `409` with its code**: `self-suspension` when `suspended: true` names the
  caller, also when another administrator stays, and `last-admin` when the account is the last
  administrator that is not suspended. The caller is checked first, so `last-admin` comes from a
  race only, or from a caller who lost the role: test:`refuses to suspend the last administrator, whoever asks`.
- **No change, no row.** A suspension of a suspended account, or a restoration of an active one,
  answers `200` with `changed: false` and writes nothing. The role stays as it is: a suspended
  administrator keeps `role = 'admin'`, and `IS_ADMIN` does not count them while they are suspended.
- **The flag is `banned` of `user`**, the column of the admin plugin, which the worker still does not
  mount. `banReason` and `banExpires` stay empty: no reason is asked, and no suspension ends by
  itself. `Account.suspended` reads `banned`, and `AdminUser.suspended` says it to the console.
- **One transaction, under `ADMIN_ROLE_LOCK`** (`setSuspended` of `instance-admin-postgres.ts`),
  because a suspension changes who counts as an administrator. The lock comes first. Then, in this
  order: the target exists, it is not the caller, the state changes, the target is not the last
  administrator, the caller is still an administrator, the write of `banned`, **the deletion of every
  session of better-auth of the account** (in both directions), and the rows of the action.
- **The sessions of the extension end outside that transaction**, by `endSessionsOf({ subject })` of
  the session store, which opens its own transaction. A suspension ends them after its commit. A
  restoration of a suspended account ends them before its commit. A suspension that changes nothing
  ends them again. See the reasons.
- **The trace is `admin_actions`** (`account-suspended`, `account-restored`): **one row for each
  workspace that the account is a member of at that moment**, with its `workspace_id`, or one row
  with no workspace for an account in none. `GET /console/workspaces/<id>/admin-reads` answers
  `{ reads, actions }` to an owner. `actions` are the 200 newest rows that name the workspace, each
  `{ action, at, admin: { email, name? }, target: { email, name? } }`. `GET /console/admin/actions`
  answers every row, so one action shows once for each workspace.
- **Each entry point refuses a suspended account with its own check**, so a session that a race left
  live is refused too:

  | Entry point                                                                                   | Check                                                 |
  | --------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
  | a new session of better-auth: the link of an e-mail, the link of the operator, GitHub, Google | the hook `session.create.before` of `authOptions`     |
  | the cookie of the console, on every route that reads it                                       | `sessionOfCookie` reads `user.banned` of `getSession` |
  | the console API                                                                               | `callerOf` reads `Account.suspended`                  |
  | an access token of a session of a workspace                                                   | `role` and `reach` of the account store               |
  | an access token of a session of an account                                                    | `reach`, `accountActive`, and `GET /session/sites`    |
  | a refresh, and a pairing code at `/session/pair`                                              | `stillOfTheWorkspace`: `role`, or `accountActive`     |
  | a claim of an approval of the console (FRU-238)                                               | `open` of `connect-routes.ts`                         |
  | the `pair` command                                                                            | `runPair` reads `Account.suspended`                   |

  The guard test `the places that turn a token into an account (FRU-281)` lists the files that read
  a cookie, verify a token of the worker key, or open a session of better-auth. It fails on a new
  one, and its control plants one.

### The reasons, and what was measured

- **The ban of better-auth is the admin plugin, and the worker does not mount it.** Read in
  `plugins/admin/admin.mjs` of 1.7.7: the plugin refuses a banned account in a hook
  `session.create.before` (`BANNED_USER`), and its route `ban-user` deletes the sessions of the
  account. Neither runs here. Measured through `handleRequest`, with the checks of the worker taken
  out: `getSession` answers the session of a banned account, with `banned: true` in its user, and the
  link of an e-mail, GitHub and Google each sign it in again:
  test:`signs a banned account in by every way, and keeps its session, without the checks of the worker`.
  With the checks: test:`signs a suspended account in by no way, and opens no session for it`.
- **Why `banned`, and no column of our own.** `IS_ADMIN` reads it, the list of the accounts of
  FRU-261 reads it, and a later lot that mounts the plugin finds its own column. Who suspended the
  account, and when, is in `admin_actions`: a `suspended_by` column would say it twice.
- **Why a hook of the worker, and not the plugin.** The reasons of FRU-261 stand: fifteen routes, and
  a hook that writes `role: 'user'` on each new account. The hook of the worker reads `banned` through
  the adapter of the call, as `signUpAllowed` does, and refuses when it has no context of a call.
  Each way to sign in gave the hook its context (measured). The way back from a provider brings
  `?error=ACCOUNT_SUSPENDED` to the console, and the link of an e-mail answers `403 account-suspended`.
  The person who opens a link learns why: the link went to the mailbox of the account.
- **Why a check at each entry point, and not only the deletion of the sessions.** A sign-in that read
  `banned` before the commit of the suspension can open its session after the deletion. And nothing
  reaches an access token after it is minted, for its ten minutes. So each place that turns a token
  into an account reads the ban at each call:
  test:`refuses the cookie on every route that reads it, and every token of the extension` writes the
  ban in the database alone, ends no session, and each check refuses.
- **Why the account store, for the tokens of the extension.** Every path of a token of the worker key
  reads `role` or `reach`: `verifyForClient` through `reaches`, `sessionStillValid`,
  `stillOfTheWorkspace`, `memberOf` and `GET /session/sites`. Every caller asks them of the account
  that acts, so a suspended account has no role. It costs one join on `user`, and no more reads.
- **Why the sessions of the extension end outside the transaction.** `endSessionsOf` holds the chains
  in its own transaction, and on a database of one connection (PGlite) a second transaction waits for
  ever. So the order carries the rule. A refusal ends nothing, because the suspension commits before
  it ends them. A session that a failed end left live is refused by the checks above, then ended by
  the next click or by the restoration, before the account can act again:
  test:`ends a session of the extension that a failed suspension left live, before it restores the account`.
- **What a restoration does not end**: an access token minted before the suspension reads again for
  the rest of its ten minutes, as the token of a member who was removed (`SECURITY.md`). It refreshes
  nothing and writes nothing: test:`restores an account: it signs in again, and its old sessions stay ended`.
- **Why one row for each workspace, and not one row that the read joins to the memberships.** A join
  through the memberships of today hides the suspension from the owners of a workspace that the
  account left, and shows it to the owners of a workspace that it joins later. A row for each
  workspace says what was true at the moment of the action, also after the account leaves and after
  it goes (the row keeps `target_email`):
  test:`keeps the action for the owners after the account leaves the workspace, and after the account goes`.
- **The lock.** Two administrators who suspend each other at the same moment leave one:
  test:`suspends one of them: the other gets « last-admin », and one administrator stays`, on a real
  server, with the table of the actions held by a third connection.

## An administrator suspends and restores a workspace (FRU-282)

D3 of FRU-260, and the decision 4 of 2026-10-19: « Lecture seule, avec un bandeau ». For an unpaid
workspace too: the reason is free text, « impayé » for example.

### The rules, in short

- **`POST /console/admin/workspaces/<id>/suspension`, body `{ suspended: true | false, reason? }`**,
  behind `instanceAdminOf`, in `ADMIN_WRITE_ROUTES`. `200 { workspace: { id, suspended,
  suspendedAt?, reason? }, changed }`. A `suspended` that is not a boolean answers
  `400 invalid-suspended`. A `reason` that is not text, or longer than `SUSPENSION_REASON_LENGTH`
  (200 characters) once it is one line, answers `400 invalid-reason` with `maxLength`. An empty
  reason is none. A workspace that does not exist answers `404 not-found`.
- **No change, no row.** A suspension of a suspended workspace, or a restoration of an active one,
  answers `changed: false` and writes nothing. The first reason stays: a second click with another
  reason does not change it. To change the reason, restore, then suspend again.
- **The administrator can be a member of the workspace.** Nothing breaks: they read it as every
  member does, and restore it from `/console/admin`, which the guard of the workspace does not cover.
- **The storage is `workspace_suspensions`** of `0018_workspace_suspensions`: `workspace_id` (the
  key, and a foreign key to `organization` that cascades), `since` (a `BIGINT` of milliseconds) and
  `reason`. A row is a suspension; the restoration deletes it. Who suspended, and who restored, is in
  `admin_actions`.
- **One transaction** (`setWorkspaceSuspended` of `instance-admin-postgres.ts`): the workspace exists
  (`FOR KEY SHARE`, so a deletion waits), the caller is still an administrator (`404` if not), then
  `INSERT … ON CONFLICT DO NOTHING RETURNING` or `DELETE … RETURNING`. A row back means a change, and
  only a change writes its action. Two administrators who suspend one workspace at the same moment
  write one row and one action:
  test:`suspends it once: one call changes it and writes one action, and the other changes nothing`.
- **A site of a suspended workspace answers as a site that does not exist.** `client` and
  `servesOrigin` of the store leave it out (FRU-495; `clientMap` before), so every route that
  resolves a `client` finds nothing, and its origin leaves the list of CORS too, unless a site of
  another workspace has it. The routes of the extension that
  take no `client` read the suspension themselves:

  | Route                                   | What a suspended workspace gives                                  |
  | --------------------------------------- | ----------------------------------------------------------------- |
  | `GET /feedback`, `POST /feedback`       | the answer of an unknown `client`, by `client`                    |
  | `POST /feedback/<id>/replies`           | the answer of an unknown `client`, by `client`                    |
  | `POST /attachments`                     | the answer of an unknown `client`, by `client`                    |
  | `GET /session/sites`, account session   | the workspace and its sites are not listed, as after its deletion |
  | `GET /session/sites`, workspace session | `401 not-a-member`, as after its deletion                         |
  | `POST /session/sites`                   | `404 not-found`, as for a workspace that does not exist           |
  | the `pair` command                      | the workspace is not one that the command knows                   |

  test:`answers every route of the widget that takes a site, for a site of a suspended workspace, with the bytes of an unknown site`
  compares the status, the headers and the body, from no `Origin`, from the origin of the site (kept
  allowed by a site of another workspace) and from another one, and counts no new note.

- **The members read.** They sign in, and every `GET` of the console answers as before. `/console/me`
  says `suspended` for each workspace, and `suspendedAt` and `reason` for a suspended one, for the
  banner. The lists and the detail of `/console/admin/workspaces` say the same three fields.
- **One guard refuses every write**: `refusedWhileSuspended` of `workspace-suspension.ts`, which
  answers `409 workspace-suspended` with `suspendedAt` and `reason`. Two dispatchers ask it, before
  their routes and after the role of the caller:
  - `handleConsoleApi`, for every method that is not `GET`, `HEAD` or `OPTIONS` under
    `/console/workspaces/<id>/`: the sites and their destinations, the domains, the connectors and
    their settings, « Send again » of a delivery and of a note, the pairing code, the name of the
    workspace, and a path that no route serves;
  - `handleOrganizationRoutes`, for every `POST` that names the workspace (the role of a member, a
    removal, an invitation and its cancellation), and for the acceptance of an invitation of the
    workspace.

  The way back from Linear reads the suspension too, and keeps no connector (`linear=suspended`; the
  console has no message for this word yet). The guard test enumerates every write:
  test:`refuses every write of the console API with 409 and writes nothing, and each one works after the restoration`
  and test:`refuses every POST of the organization plugin that changes the workspace, and lets a member leave`.
  test:`names every route of the console API that writes, and the guard comes before each one` reads
  the routes in `console-api.ts` and `console-notes.ts`, fails on a route that no case names, and on a
  route above the guard.
  test:`serves the paths of the workspaces in console-api.ts only, so no route of a workspace skips the guard`
  fails on a path of a workspace in any other file, `app.ts` included.

- **What stays allowed** is `ALLOWED_WHILE_SUSPENDED`, each with its reason:
  - **a member leaves** (`/organization/leave`): nobody is kept in a workspace they do not want;
  - **its owner deletes it** (`DELETE /console/workspaces/<id>`): see the reasons;
  - the refusal of an invitation names no workspace, so the guard does not see it;
  - the writes of the administrator of the instance are under `/console/admin`, which this guard
    does not cover. The deletion of FRU-284 deletes a suspended workspace too.
- **The deliveries wait.** `dueDeliveries` leaves out a delivery whose connector is of a suspended
  workspace, so no attempt is made and no failure is counted. Its `next_at` stays, so the next pass of
  the timer after the restoration sends it, and `dropAbandonedDeliveries` keeps it, because it reads
  `next_at IS NULL` only:
  test:`sends nothing while suspended, counts no attempt, and sends after the restoration`,
  test:`keeps the count of a delivery that failed before the suspension, and goes on from it after`.
- **The trace is `admin_actions`**: `workspace-suspended` and `workspace-restored`, with
  `workspace_id`, no target, and `{ "reason": … }` in `detail` when the call gave one. The owners read
  it in `actions` of `GET /console/workspaces/<id>/admin-reads`, each `{ action, at, admin, reason? }`
  with no `target`; `TracedAction.target` is optional since this ticket.

### The reasons, and what was measured

- **Why a table of its own, and not two columns of `organization`.** The ticket offered columns on
  `organization`. That table is of better-auth, and two tests hold it: `auth-schema.test.ts` compares
  its columns with the ones that better-auth makes, and
  test:`knows the seventy BIGINT columns of the worker, and that better-auth has none` says that
  better-auth reads no `BIGINT`, on a pool with no parser of ours. A `suspended_at` there breaks
  both, or is not a `BIGINT`. A row of the worker keeps the convention, cascades with the workspace,
  and makes « changed » one statement.
- **Why in the read of the site, and not a check in each route.** Every route of the widget reads its
  site with `client`, and the list of CORS asks `servesOrigin` (FRU-495; both read `clientMap`
  before). A site that these reads leave out is unknown by construction, on the routes of today and
  on the next one. The cost is one `NOT EXISTS` on a key, in the statement that the request already
  runs.
- **Why `409`, and not `423`.** Every refusal of the console that a person can understand is a `409`
  with its code (`self-removal`, `last-admin`, `too-many-domains`). The console reads the code.
- **Why the guard comes after the role.** A person who is not a member must get the `404` of a
  workspace that does not exist, and not learn that one is suspended:
  test:`refuses a write to a member who is not a member of the workspace with 404, not with the suspension`.
- **Why the owner deletes a suspended workspace.** Read-only is about the use of the service, and a
  deletion uses none. A person whose data is kept must be able to have it deleted, paid or not, and
  the trace of the suspension stays in `admin_actions` after the workspace goes (`set null`):
  test:`lets the owner delete a suspended workspace, the one write of the console API that it allows`.
- **Why the sessions of the extension are not ended.** They reach no site of the workspace while it is
  suspended, and a restoration gives them back their sites. A person who leaves, or a workspace that
  is deleted, ends them as before.
- **The reason is for the members.** A guest reads it too, in `/console/me`. `docs/privacy.md` says to
  write nothing in it that a member must not read.

## An administrator deletes a workspace (FRU-284)

### The rules, in short

- **`POST /console/admin/workspaces/<id>/deletion`, body `{ name }`**, behind `instanceAdminOf`, in
  `ADMIN_WRITE_ROUTES`. `200 { workspace: { id, name }, gone: { sites, members, invitations,
  connectors, keptNotes } }`. A `name` that is not text, or is blank, answers `400 invalid-name`. A
  name that is not the one of the workspace answers `409 name-mismatch`: the comparison is exact,
  case included, after the spaces at both ends are dropped. A workspace that does not exist, and a
  caller who is no longer an administrator, answer `404 not-found`.
- **At once, and for good.** No delay and no bin: the ticket says « immédiate et ne s'annule pas ».
  The typed name is the confirmation.
- **The path of the owner.** `dropWorkspace` of `accounts-postgres.ts` is the one deletion, which
  `deleteWorkspace` of the account store calls too: the notes that the worker keeps go first, while
  the sites still name them (FRU-194), then the foreign keys take the rest.
- **One transaction** (`deleteWorkspace` of `instance-admin-postgres.ts`): the lock of the role,
  its members (`holdMembers`, FRU-324), the workspace `FOR UPDATE` (a write that names it waits, then finds nothing), the caller is still
  an administrator, the name, the counts, the sealed keys of its Linear connectors, the action, the
  deletion. test:`refuses the deletion: it waits for the removal, then reads that the account is no administrator`
  fails without the lock.
- **After the commit**, as the deletion by the owner: each OAuth token of Linear is revoked
  (`revokeLinear`, best effort), and the sessions of the extension of the workspace end. The owner
  revokes before the deletion, and that is safe there because nothing refuses it; here a name or a
  role can refuse, so the revocation waits for the commit, and a refusal leaves the connectors working.
- **The trace is `admin_actions`**: `workspace-deleted`, no target, and `workspace_id` empty, since
  the cascade of the deletion would empty it. `detail` keeps `{ workspace: { id, name }, gone }`, and
  `GET /console/admin/actions` answers that `workspace` for the row. No owner reads it: there is no
  workspace left to read it in.
- **`kind` of `GET /console/admin/actions`** takes one kind of `ADMIN_ACTIONS`, and `400 invalid-kind`
  for another word. The page Instance asks `kind=workspace-deleted` at each visit: those rows name no
  workspace that exists, so the visit leaves no trace with an owner, as Mathieu asked of that page on
  2026-10-19.

## An administrator writes in a workspace (FRU-283)

Decision 2 of 2026-10-19: « Directes, tracées ».

### The rules, in short

- **Five `POST` routes in `ADMIN_WRITE_ROUTES`**, each read by `writeInWorkspace` of
  `instance-admin.ts`: the role of a member, a member added, the owner, an invitation, a new
  workspace. A person is named by the address of their account (`normalizeEmail`), not by an id: the
  console types an address. The new workspace is `POST /console/admin/new-workspace`, because
  `POST /console/admin/workspaces` would share the path of the list.
- **The rules of the routes of the members, not new ones**: `GIVEN_ROLES` for a role (`guest` is
  made by an invitation that names sites, and an administrator does not make one), `admin` or
  `member` for an invitation, `workspaceName` (moved to `accounts.ts`) for a name, a workspace that
  keeps an owner, the invitations of a person whose role no longer invites cancelled, the sites of a
  guest gone with the role of a guest.
- **One transaction for each write** (`inWorkspace` of `instance-admin-postgres.ts`): the lock of the
  role, its members (`holdMembers`, FRU-324), the workspace `FOR UPDATE`, the caller still an administrator, the workspace not suspended,
  then the rule, the write and the action. The route runs it in `oneAtATime` of
  `auth-organization.ts`, so a call of the plugin on the same workspace in this process waits.
- **The owner.** The account becomes the owner; every other owner becomes an admin. The ticket says
  « changer le propriétaire », and removing nobody is the choice that can be undone. A suspended
  account (FRU-281) is refused: it could not open the workspace it owns.
- **The invitation** is the row that the plugin writes, with the administrator as `inviterId`.
  `inviterStillInvites` takes it while that account is an administrator (`role` is `admin`, not
  banned), and refuses it after. An address that has an account is refused with `has-account`: it is
  added, not invited. Its message is `mailAdminInvitation` of `auth-organization.ts`, under the
  windows of `mayMail`, after the commit; `mailed` is kept on the row as for a member.
- **The trace** is one row of `admin_actions` for each change, with `workspace_id`, the person and
  `{ role }` in `detail` (and `previous` for the owner). The owners read it in `actions` of
  `/admin-reads`, with `role`.

## An administrator deletes an account (FRU-285)

D5 of FRU-260, and decision 3 of 2026-10-19: « Refusé tant qu'il y a des workspaces ».

### The rules, in short

- **`POST /console/admin/users/<id>/deletion`, body `{ email }`**, behind `instanceAdminOf`. The
  address is the confirmation, as the name is for a workspace (FRU-284). `200 { user: { id, email },
  workspaces }`; `409 sole-owner` with `workspaces`, `409 self-deletion`, `409 last-admin`,
  `409 email-mismatch`; `400 invalid-email`; `404` for an account that does not exist.
- **One transaction** (`deleteAccount` of `instance-admin-postgres.ts`): the lock of the role, the
  account `FOR UPDATE`, the rule of the last administrator before the check of the caller (as in
  `setInstanceAdmin`), the address, the memberships of the account then its workspaces `FOR UPDATE`,
  the owners counted, one action for each workspace, then `DELETE FROM "user"`. The foreign keys do
  the rest.
- **A route of better-auth in the same moment** (FRU-324, « A workspace keeps an owner » below): the
  count above is not enough alone, because better-auth counts, then writes, in no transaction.

## A workspace keeps an owner (FRU-324)

A heavy review of #373 (FRU-285) found it: the deletion of an account counted the other owner of a
workspace, and a route of the organization plugin took that owner away before the deletion
committed. The workspace had no owner, which nobody repairs from the console.

### The rules, in short

- **The trigger `member_keeps_owner`** (`0020_workspace_keeps_owner`) runs after each `UPDATE` of
  `role` and each `DELETE` on `member` that takes an owner away. It holds the workspace
  `FOR NO KEY UPDATE`, then counts the owners in a new statement, and raises `check_violation` when
  none is left. The write of better-auth and the lock are one transaction: the statement of the
  plugin. A workspace whose row is gone (a deletion in progress, or done) is not counted.
- **Not a lock in the route of the worker.** better-auth writes through its own pool, in no
  transaction: a route that held the workspace on a connection of its own while better-auth wrote on
  another one would hold two of the ten connections of the pool for each call, and ten calls on ten
  workspaces at once would wait for ever. The trigger holds nothing outside the statement.
- **Members, then the workspace.** The trigger runs after PostgreSQL holds the row of the member. A
  writer that holds a workspace and then writes its members (`dropWorkspace`, `deleteWorkspace` and
  `inWorkspace` of the administrator) calls `holdMembers` first; `deleteAccount` holds the
  memberships of the account first. With the workspace first, the route and the deletion waited for
  each other, and PostgreSQL ended one of them on a deadlock after a second (measured: the two cases
  « neither ends on a deadlock » of `workspace-keeps-owner.test.ts` fail without `holdMembers`).
- **The refusal is a failure of better-auth.** The plugin answers `500`, and the worker `502
  auth-unavailable`. An owner who asks to leave again gets the refusal of better-auth of the last
  owner, `400`, since better-auth reads the owners first. It is the answer of a race with an administrator, not of a click alone.
- **The sessions of the extension** are in another store: `endSessionsOf({ subject })` runs before the
  transaction (after a first pass of the checks alone, so a refusal ends nothing) and after it.
- **`soleOwner`** on each workspace of `GET /console/admin/users` says that the account owns it alone:
  the console holds « Delete » and lists those workspaces before the person presses anything.
- **The notes** are not touched. Their rows of the index lose the account (`ON DELETE SET NULL`), and
  the list says `former-member`, as for a member who left.

## The notes of a site that goes (FRU-194)

**The rules, in short:**

- **A site that is removed takes the notes that the worker keeps for it**: its rows of `notes`, their
  replies (`note_comments`, by their key), and the deliveries that wait to send them. A workspace that
  is deleted does the same for each of its sites. The notes already in a tracker stay there.
- **One transaction**: `removeSite` deletes the site and `dropKeptNotes` in it, so a site that is still
  there keeps its notes, and a site that is gone keeps none. `deleteWorkspace` reads its sites, then
  deletes their notes and the workspace.
- **A delivery names its site in its body only**, as `pendingOf` reads it. The deletion reads the body
  the same way, and only among the connectors of the workspace: a delivery of another workspace that
  names the site is not one of its own.
  test:`removes the notes, the replies and the deliveries of a site that goes, and of no other site`,
  test:`removes the notes of every site of a workspace that goes, and of no other workspace`.

**Why delete.** Removing a site has no undo (FRU-165), and a site added again gets a new id, so it
would never read the old notes. A note that nobody can read is personal data kept for no reason. The
console says it before the click: « The notes that Fruitback keeps for it are deleted. » The notes of
sites removed before this change stay: no migration deletes them, because a note copied from SQLite
under a client that is not a site looks the same. `forget` deletes them.

## The notes of the instance, for its administrator (FRU-272)

**The rules, in short:**

- **`GET /console/admin/notes` is the list of the notes of a workspace for the whole instance**: the
  query of `console-notes.ts` (`site`, `stage`, `place`, `q`, `cursor`, `limit`) plus `workspace`,
  less `mine`. Each row names its workspace. No counts by place and no delivery: the screen of the
  instance lists, and « Send again » is for the people of the workspace.
- **`text` is there only for a note that the worker keeps in `notes`**, and `excerpt` always.
  `keptTexts` of `instance-admin-postgres.ts` reads the number of the row from the reference
  (`rowOfIdentifier`), then takes the text only when the site of the row and the id that the widget
  gave the note are the ones of the index. The reference alone is not enough: a tracker can name an
  issue `FB-12` (a team of Linear keyed `FB`), and a page writes the ids of its notes, so another site
  can reuse one. test:`answers the text of a note the worker keeps, and of a note of a tracker its excerpt only`
  plants both, and fails without either check.
- **No gate on the place.** A note sent to a receiving address (REST) is kept in `notes` first
  (FRU-122), and the administrator reads its text. A note of `fruitback` on a worker whose store is
  Linear has no row in `notes`, and gets no text.
- **No call to a tracker.** The route reads the database and nothing else:
  test:`calls no tracker to read the notes, and the control sees the call of a read of Linear`, whose
  control is a read of a Linear store under the same stub.
- **The author is a kind, never a name.** The name of a member is for the people of the workspace.
- **The trace names the workspaces of the page**, as every list (`notes` in `admin_reads`).

## A reply from the page, the store half (FRU-257)

**The rules, in short:**

- **`NoteStore.reply` writes a reply under one note, and `takesReplies` says which store takes one.**
  Linear (`commentCreate`), the database (`note_comments`) and the store of the dev loop take one.
  GitHub does not: it is a store of the environment, and no connector of a workspace yet (FRU-188).
- **A site takes no reply when nobody would read it back**: a tracker whose workspace hides its
  replies (FRU-102), and a plugin that receives (Slack). `withSettings` and `receivingStore` take
  `reply` off, and the routed store asks the store of the client (`repliesFor`). An address (REST)
  takes one since FRU-660: the worker keeps it, and the address is told by `note.replied`.
- **The text says who wrote it, on a line that the reply cannot imitate** (`reply-text.ts`). A
  tracker writes under the identity of its key: the app of Fruitback for OAuth, the owner of a
  personal key. So the first line names the person, and says « member of {workspace} » or « not
  verified ». Every line that the person wrote is quoted, so a forged line is a line of the quote.
  test:`never lets what somebody wrote pass for the line that says who wrote it`. The line is in the
  language of the team, like a description (FRU-39).
- **The database writes a reply under a note of the client only**, and answers `undefined` for
  another: test:`writes a reply under a note of its site only, and under no number that is not a note (FRU-257)`.
  Linear takes the id of an issue: the route checks that the issue is one of the page of the site
  before it asks the store (the route half).

Decided for Mathieu on 2026-10-18: the identity of the connector with the name in the text, a guest
replies, and on a public site mounted by the extension with no session, only the field is hidden.

## A reply from the page, the route half (FRU-257)

**The rules, in short:**

- **`POST /feedback/<id>/replies?client=<site>`, body `{ url, body, name? }`.** `replyAuthorFor`
  holds the rule of Mathieu: a session of the workspace of the site replies on any site, named by
  its account and its workspace; no token replies on an `everyone` site only, under the name typed.
- **The note is found before it is answered.** The route reads the page for the site, in each of its
  places (FRU-123), and replies only in the place where the id is a note. Linear takes any id it
  knows: this read is what keeps a site from replying under the note of another.
- **`canReply` is the reader's**: added after the cache, like `identified`, and absent where the
  store of the site takes no reply or the worker hides the replies.
- **The limit of 5 anonymous replies a minute counts in its own key** (`checkReplyLimit`), after the
  reply is one the worker would take, so a refusal costs no reply of the minute. The limit of all
  requests still applies above it.
- **The page is read again by everybody after a reply** (`invalidatePages`): a reply that the widget
  does not see at once reads as lost.

## « Looks fixed » and « Still wrong » (FRU-294)

**The rules, in short:**

- **One route, `POST /feedback/<id>/check?client=<site>`, body `{ url, verdict, body? }`**, and not
  `/check` and `/reopen`: the guards, the read of the note and the answer are the same, and only the
  store call differs. `verdict` is `fixed` or `wrong`.
- **`NoteStore.check` writes the verdict; `takesChecks` says where.** Linear, the database and the
  store of the dev loop take one. GitHub does not, as for a reply. A store with `check` has `reply`:
  a site that takes no reply (`withSettings`, `receivingStore`) takes no verdict.
- **« wrong » writes the reply first, then moves the note** (Linear: `reopenStateOf`, the first
  state of type `triage`, else `backlog`, else `unstarted`, first of the board). A move that fails
  leaves a « wrong » reply on a note still done: it reads as not confirmed, and a second try writes
  the reply again and moves it. The other order left a note moved with no reply, which a second try
  refused as `409 not-done` (raised in review). The database does both in one transaction.
- **The verdict lives in the replies of the note, never in a second model.** `checkText` writes the
  line of who wrote it, then the line of the verdict; `verdictOf` reads it back, in either language
  of a team; `checkedOf` takes the newest verdict, and a « wrong » after a « fixed » undoes it. So a
  note reopened and done again can be checked again.
- **Who: the author the index keeps, or `manage-sites`** (arbitration of 2026-10-20, option A). The
  author is `NoteIndex.authors`, the account of a member that a session of the extension planted;
  nothing that the page or the note claims.
- **The stage is read for the request, never from the cache**, and must be `done`. The cache of the
  page is emptied after the verdict, and the index gets the stage that the store answered.
- **One verdict at a time on a note** (heavy review): the guards read the store, then the store
  writes, and two requests can pass the guards together. A key of the `kv` (`incr`, `CHECK_LOCK_MS`)
  holds the note for the time of the write and is freed when the store answers, whatever it said.
  Under the key the note is read again: a request that read before another wrote, and takes the
  key after it, must see that verdict (lite review of #376).
  The `kv` is the database, so the replicas share it.
- **An index that does not answer is a store that does not answer** (`indexedAuthorOf`): `502`,
  never « no author », which would refuse the author.
- **`checked` and `mine` are added after the cache.** `checked` comes from the replies, so a read with
  the replies hidden says none; `mine` is the reader's.

## The author edits an open note, and a tracker gets a reply (FRU-605)

**The rules, in short** (arbitrated by the orchestrator on 2026-11-08, in FRU-605):

- **Open is `new`, `todo` or `progress`** (`EDITABLE_STAGES`). A note `done` waits for the verdict
  of its author, and a `closed` note says nothing more: `409 not-open`, with its stage. The worker's
  own store reads the stage again under the lock of the row, as before.
- **The description of a tracker is never written again.** The team may have changed it there.
  Linear gets a comment: the line of who wrote it, « Edited the note », then the new text, quoted
  (`editText(…, true)`). The read of Linear takes the text of a note from its newest such comment
  written before the issue was done or canceled (`withEditedText` in `toNoteIssue`, `completedAt` and
  `canceledAt`). The comment is read as text, as a verdict is: a person of the team can type it in
  Linear, and can change the description too. A reply of the page cannot: its second line is empty.
- **Where the replies are hidden, a tracker takes no edit** (`editsInReplies`, `takesEdits(…,
  policy)`): a read would show the text of before. This covers a worker that hides them, and a
  connector whose workspace hides them (`withSettings`).
- **An address keeps the edit in the worker's own store, and gets `note.edited`**, ids only
  (`noteEventBody`): the workspace, the site, `identifier`, `note.id` as `get_note` of `/mcp` takes
  it, and `at`. Never the text, for the reason of FRU-475. A queue that refuses the row is logged and
  the author is answered, as for `note.created`. The console lists it as « Note edited by its
  author ». `DELIVERY_EVENTS` gains it; the column is a text, so no migration.
- **GitHub takes an edit the way Linear does** (FRU-628): a comment « Edited the note » with the new
  text, the body of the issue never written again, the issue read again after the comment, and a
  read that takes the text from the newest such comment written before `closed_at`. See « GitHub
  takes the writes of a person (FRU-628) » below.
- **A tracker has no lock, so Linear reads the stage again after the comment** (round 4 of #866).
  An issue done or canceled by then had its move before that read: the comment is deleted, and the
  route answers `409 not-open`. A move after that read comes after the comment too, and the read of
  the note keeps it as an edit of before, stopped at `completedAt` or `canceledAt`. So no edit that
  crossed a move stays, and a reopened issue never takes the text of one
  (test:`deletes its comment when the issue is completed once the comment is written, and says not-open`).
  A comment Linear refuses to delete is written again with no text (`retractEdit`), so that a reopen
  never makes it the text (round 6 of #866); refused both ways, the route answers `502`.
  A read of the stage that fails deletes the comment as far as Linear lets it, and the route answers
  `502`: the author tries again, and nothing stays that nobody answered for (round 5 of #866).
  A move to done **after** that read is a move after the comment: its `completedAt` is later than the
  comment, which is an edit of the note while it was open, and the text it gives is the right one.
- **The comment is recognized by its text, not by its Linear author** (round 3 of #866): with an
  OAuth connection as the app, Linear may write it with no `user`, and nobody measured it; a filter on
  the author could drop every real edit. Whoever can type it in Linear is of the team that owns the
  issue, and can rewrite its description too, as for a verdict (`verdictOf`).
- **The event names the site the route found the note in** (`target.clientId`), and none is queued
  when there is no site: an id of a note that `/mcp` cannot read back helps nobody (review of #866).

## The author moves an open note (FRU-605)

**The rules, in short** (arbitrated by the orchestrator on 2026-11-08, Q4 of FRU-605):

- **`POST /feedback/<id>/place?client=<site>`, body `{ url, anchor, viewport }`** (`postMove`,
  `edit-routes.ts`). The anchor and the viewport are checked by `noteAnchorSchema` and
  `noteViewportSchema` (`400 invalid-place`). **The same page only**: the note is read in the store by
  `url`, its page.
- **Taken where an edit is** (`takesEdits` and `NoteStore.move`), with its guards: the author, an
  open stage (`409 not-open`), one place. The read offers it where it says `editable`: one flag for
  two actions that have the same rule.
- **The worker's own store** replaces the anchor and the viewport, and writes « Moved the note »
  with the element quoted (`moveText`), under the lock of the row. **Linear** keeps its description:
  the comment holds the new place too, in base64url between a fence (`moveText(…, true)`), so that no
  text of the page closes the fence. A read takes the newest place written before the issue left the
  open stages (`withMovedPlace` in `toNoteIssue`, `closedAtOf`). The comment is kept only while the
  issue is open (`commentWhileOpen`, shared with the edit).
- **An address** keeps the move and gets `note.moved`, ids only. GitHub keeps it as Linear does (FRU-628).
- **One move at a time on a note**, a key of the KV as for a withdrawal (`409 move-in-progress`,
  review of #877): a tracker has no lock, and a double click would write two comments. The key holds
  15 minutes (`MOVE_LOCK_MS`), longer than a call to a tracker can last (`fetch` of Node gives up
  after 300 s with no headers and 300 s with no body), so it never expires under a move still running;
  it is let go as soon as the store answers, in three tries, and a key that stays is said in the log
  (`letGo`, round 6 of #877). Then each move of that note answers `409 move-in-progress` until the
  key expires, and the widget tells the author why (round 10 of #877). This is accepted: a shorter
  key, or a key renewed during the call, writes to the KV that just refused three writes, and a key
  that expires under a move still running lets in a second move, which writes a second comment.
- **The limit of the read of Linear** (review of #877): a read takes the newest
  `COMMENTS_PER_ISSUE` (20) comments of an issue, newest first as Linear gives them. An edit or a
  move older than the 20 newest comments is not read, and the note shows the text or the place it
  was sent with. It is accepted: a note with twenty comments after its last edit is a conversation
  of the team in Linear, and rewriting the description, which would hold it for ever, is excluded
  (Q2 and Q4 of FRU-605). The author can edit or move it again.
- **The key is let go by `set(key, '0', 1)`**, as for a verdict: the next count is 1 at once, on
  every `Kv` (test:`counts from 1 again at once when a count is set back to "0" for 1 ms, and after that ms`).
- The extension relays `/place` (`PLACE_PATH`).

## The author withdraws an open note (FRU-605)

**The rules, in short** (arbitrated by the orchestrator on 2026-11-08, Q3 of FRU-605):

- **`POST /feedback/<id>/withdraw?client=<site>`, body `{ url }`** (`postWithdraw`, `edit-routes.ts`).
  The guards of an edit: the author the index keeps, by a session (`403 not-allowed` for anybody else,
  a role that manages the sites included: the team closes a note in the console), an open stage
  (`409 not-open` with its stage), one place (`403 withdrawals-not-taken`).
- **Nothing is deleted.** The worker's own store sets `closed` and the built-in status, and writes a
  reply « Withdrew the note » (`withdrawText`), in one transaction under the lock of the row. Linear
  writes the reply, then moves the issue to the first state of type `canceled` of the board
  (`withdrawStateOf`), read **before** the reply: a team with none fails with nothing written, and a
  move that Linear refuses takes the reply back, so a new try does not pile replies up (review of
  #870, test:`fails with nothing written when the team has no canceled state (review of #870)`). GitHub
  writes the comment, then closes the issue with `state_reason: not_planned` (FRU-628). An address
  keeps it in the worker's own store and gets `note.withdrawn`, ids only.
- **One at a time**: a key of the KV, as for a verdict (`409 withdraw-in-progress`). A tracker has
  no lock, and a double click would write two replies.
- **Linear reads the stage again after the reply**, as for an edit: an issue the team marked done or
  closed meanwhile keeps its state, the reply is deleted, and the route answers `409 not-open`
  (test:`deletes its reply and moves nothing when the team marked the issue done meanwhile`).
- **`withdrawable: true` is added after the cache**, as `editable`; the route decides again. A
  withdrawal does not depend on the replies being shown: the stage says it on its own.
- The extension relays `/withdraw` as it relays `/text` (`WITHDRAW_PATH`, `relay.ts`).

## GitHub takes the writes of a person (FRU-628)

**The rules, in short** (arbitrated by the orchestrator on 2026-11-27, wave 7):

- **Every write is a comment of the issue**, written with the installation token of the App
  (« Issues: Read and write », the one permission the App already asks for): `POST
  /repos/{owner}/{repo}/issues/{n}/comments`. A reply as `replyText`, a verdict as `checkText`, an
  edit as `editText(…, true)`, a move as `moveText(…, true)`, a withdrawal as `withdrawText`. The
  body of the issue is never written again.
- **« Still wrong » reopens the issue** after its comment (`PATCH` with `state: open`,
  `state_reason: reopened`), in the order of Linear: a reopen that fails leaves a « wrong » comment on
  an issue still closed, and a new try writes both.
- **A withdrawal closes the issue with `state_reason: not_planned`** after its comment, which gives
  the stage `closed` (`stageForGithubIssue`), or the stage the site gives `closed:not_planned`. A
  close that GitHub refuses deletes the comment, so a new try does not pile comments up.
- **An edit, a move and a withdrawal are kept only while the issue is open**, as for Linear
  (`commentWhileOpen`): the issue is read before the comment (closed: `not-open`, nothing written)
  and again after it (closed meanwhile: the comment is deleted, else written again with no text, and
  the route answers `409 not-open`). A read takes the text and the place of the newest such comment
  written before `closed_at` (`withEditedText`, `withMovedPlace`). `editsInReplies`: where the replies
  are hidden, no edit and no move. The limit of the read of Linear holds here too: a read takes the
  newest `COMMENTS_PER_ISSUE` (20) comments, so an edit or a move older than them is not read, and the
  note shows the text or the place it was sent with. A withdrawal comment holds neither the line of an
  edit nor the one of a move, so a note reopened after it keeps its text and place
  (test:`leaves the text and the place of a note reopened after a withdrawal as they were (review of #996)`).
  Only the team reopens a withdrawn note, in GitHub: « Still wrong » takes a note `done`, and a
  withdrawn one is `closed`. The withdrawal changes no text, so the last edit of the author, written
  while the note was open, stays its text, as on Linear
  (test:`reads the last edit of the author as the text of a note that the team reopened after its withdrawal (review of #996)`).
- **The number of the issue comes from the read, and its `id` must match.** GitHub writes under the
  number of an issue (`#12`), and its REST API finds no issue by its `id`. So `ReplyTarget` carries
  the `identifier` that the read gave (`writeReply`, the verdict, `reply_to_note` of `/mcp`), and an
  edit, a move and a withdrawal carry it already. Before it writes, the store reads `GET
  …/issues/{n}`: an issue of another `id`, a pull request or an issue that GitHub deleted (`410`) is
  no note of this client, and nothing is written. A caller that gives no number gets a `StoreError`
  (`502`), never a write to a guessed issue.
- **Who.** The routes decide, as for every store: nothing here widens who may reply, give a verdict,
  edit, move or withdraw. The comment shows the App as its author on GitHub; the line at the top of
  the text says who wrote it, as for Linear.

The REST documentation (« Permissions required for GitHub Apps », read on 2026-11-27) lists, under
« Issues », for an installation token: `GET …/issues/{n}` with « read », and `POST
…/issues/{n}/comments`, `DELETE …/issues/comments/{id}`, `PATCH …/issues/comments/{id}` and `PATCH
…/issues/{n}` with « write ». The four writes are also listed under « Pull requests », and the page
says that such an endpoint « work[s] with any one permission from a set »: « Issues » alone does it,
and nothing in the page is particular to a repository of an organisation. Every case runs
against a GitHub simulated in the tests (`github.test.ts`, `store-conformance.test.ts`): no real
repository was written, and no App of a test repository is installed.

## The status of a note, from its thread on the page (FRU-718)

- **No new route.** The thread of the widget calls `POST /feedback/<id>/status` of FRU-367, with its
  rights: a session that writes on the site, of the person who left the note or of a role with
  `manage-sites`. A visitor known by their browser has no session, and changes no status, even of
  their own note (decision of the orchestrator, 2026-11-26): `401`.
- **The tracker follows by the same path as the console.** The worker's own store and an address
  take a status; a note of a tracker is `403 statuses-not-taken`, and the console offers no status for
  it either. No second path writes the state of a tracker.
- **`canSetStatus: true` is added after the cache**, as `editable` (`statusSetterOf`). It reads no
  session in the store: `memberOf` checks the token and the reach, so a reader with no token costs no
  query, then `takesStatuses`, then the role. The route reads the session again, and decides. A store
  that does not answer costs the menu, never the read: before this, a read whose session store was
  down still answered (`accounts-postgres.test.ts`), and it still does. The cost, measured on a page
  of 50 notes, is in the pull request of FRU-718.

## The author edits a note (FRU-475)

**The rules, in short** (the ticket left every choice open; the agent decided the simplest and the
safest, 2026-10-28):

- **One route, `POST /feedback/<id>/text?client=<site>`, body `{ url, text }`** (`edit-routes.ts`).
  The text is trimmed, never empty, at most `NOTE_MAX_LENGTH` (`400 invalid-text`).
- **Who: the author the index keeps, and nobody else.** `NoteIndex.authors`, as for a verdict, with a
  session of the extension read again in the store. A role that manages the sites does not rewrite
  somebody else's words (`403 not-allowed`); a visitor and a token of a site are nobody the worker
  can name (`401`).
- **Until when: while the note is `new`.** The stage is read in the store for the request, and again
  under the lock of the row (`SELECT … FOR UPDATE`): a note the team moved meanwhile is `409 not-new`,
  and nothing is written (test:`writes nothing on a note that moved since the route read it, nor on a note of another site`).
- **Where: `NoteStore.edit`, the worker's own store only; `takesEdits` says where.** A note of a
  tracker is the team's issue there, and an address (`receivingStore`) already has the note it was
  sent: both refuse (`403 edits-not-taken`), and nothing is sent again to a tracker or an address. A
  site with two places or more takes no edit either: its notes are read in each place.
- **History: none.** The text of before is not kept anywhere: a person may edit a note to take out what
  they should not have written. In the same transaction the store writes a reply under the note,
  `editText`: the line of who wrote it, then « Edited the note ». No text in it.
- **`editable: true` is added after the cache**, as `mine`: on a note of the reader, still `new`, on a
  site with one place whose store takes an edit. The route decides again; the flag only says where to
  offer it.
- **The index follows the text.** The route writes the excerpt again with `NoteIndex.reword`, so
  the list of the console shows the new words at once. `refresh` never writes an excerpt: a read
  that started before the edit would put the text of before back (balanced review of #661)
  (test:`keeps the new excerpt when a read that started before the edit refreshes the index after it`).

## Where the notes go, and the fixes to check, in `GET /session/sites` (FRU-295)

**The rules, in short:**

- **`destination: { label }` is the label of the first destination of the site**, the one the
  console shows, or « Fruitback » with none; for a role with `see-tracker` only (`destinationFor`).
  A first destination with no label gives no field: absent, never a guess.
- **`toCheck` is read from the index** (`NoteIndex.toCheck`): rows of the account (`author_kind =
  'member'`), at `done`, whose `confirmed` is not true. For the session of an account only.
- **`confirmed` is written by `refresh`** from the replies of the read (`checkedOf`), **only where a
  verdict can be given** (`verdicts`: the read shows the replies and `takesChecks` of the place).
  Elsewhere it is emptied, and `toCheck` counts `confirmed = false` only: a count that nobody can
  lower would never go down (heavy review). The route of a verdict refreshes the row with the reply
  it just wrote. A note of before the column is empty, and counts once a read of its page has seen
  its replies.
- **No cache of the count anywhere**, in the worker or in the extension: a stale count says there
  is nothing to check. The index can be late, and `asOf` says by how much.
- **Migration `0019_note_index_confirmed` only adds a column that may be empty**: no row moves.
  test:`keeps every row of the index, and counts no note of before until a read says a verdict can be given`.

## The first reviewer, named in the environment (FRU-108)

Gone with FRU-226: `first-reviewer.ts` and `announceFirstReviewer` are removed, and the variable is
refused by its sentence. What follows is the history.

- **`FRUITBACK_FIRST_REVIEWER` names the person, and the worker mints their code when it starts**,
  only while `SessionStore.holdsSession()` is false: no session, live or ended. A code that nobody
  spent is not a session, so each start mints another one until somebody pairs.
- **`first-reviewer.ts` holds it, `announceFirstReviewer` in `app.ts` writes the lines, and
  `server.ts` calls it after the boot lines.** It never rejects: a store that does not open is one
  line of error, and the worker serves.
- **The code is in the log in the clear.** That is the price of not entering the container, and why
  the variable is off by default: `SECURITY.md` says who can then pair.
- **`readConfig` refuses the variable where it would do nothing**: with no sessions, with a value
  that names nobody, and on a worker with accounts or workspaces, where a session names a workspace.
- **The link needs `FRUITBACK_PUBLIC_URL`**: the container does not know its address. Without it
  the code is written alone.
- **Measured on the image built from this branch**, from an empty folder with `docker-compose.yml`
  and a `.env` of eight lines, under `env -i`: the first start writes the code, `POST /session/pair`
  with it answers `200` and a token of the person named, the next start writes nothing. With
  `FRUITBACK_PUBLIC_URL` the line is the link, and `GET /pair` answers `200`.

## The index of the notes (FRU-237)

### The rules, in short

- **One row for each note planted for a site of a workspace**, in `note_index`, wherever the note
  went (`notes-index.ts`, `notes-index-postgres.ts`). A worker with no database has no index.
- **At most `EXCERPT_LENGTH` (64) characters of the text**, in `excerpt`, and nothing else of it
  (Mathieu, 2026-10-13: « oui sans le texte », then « les 64 premiers caractères juste pour
  l'identification des notes »). Counted in code points, cut between two graphemes, spaces made one.
- **No typed name, no typed address.** `author_kind` and, for a member, the account.
- **Written when the note is planted, and its stage when a read asks the store**: in the loader of
  the read cache, so once for each answer of the cache. The worker learns that a tracker moved a
  note nowhere else: no webhook, no poll. A count can therefore date; `asOf` is the oldest instant
  at which a store confirmed a note of the site.
- **A note from before the index is written at the first read of its page**, with what the read
  says: no `channel`, `verified` or `visitor` for its author, the instant the widget wrote.
- **`channel` is `extension` when a session of the workspace signed the note**, and `script`
  otherwise. An extension used with no session is `script`: nothing tells them apart, and nothing
  more is asked of the browser.
- **The index never fails a note**: `indexed` logs and goes on. **An index that does not answer
  costs the counts of the list of the sites, never the list.**
- **A row goes with its site and its workspace** (foreign keys `cascade`), and the notes of the
  worker's own store go too (FRU-194). **`forget` removes the rows of the notes it deletes, before it deletes them**: an index that
  does not answer stops the command with nothing deleted. **And again after**: a read of their page
  that asked the store before the deletion may have written a row back in between (found in the
  review of #300, test:`leaves no row of a forgotten note that a read of its page wrote back during
  the command`). A read that starts after the deletion does not find the note. A read that asked the
  store before it and writes after the second removal can still write a row back: a window of one
  read, not closed here. A row is named by the reference of the note **and** the id the widget gave
  it: a tracker of another workspace may call an issue `FB-12` as well, and its row stays.
- **`forget --note <id>` removes the row of a note that went to a tracker**, whatever the store
  (decided by the orchestrator, 2026-10-13): the index keeps no address and no name, so the
  operator reads the `id` of the note in the issue. The command says so when it cannot find a note
  of a tracker by `--email` or `--name`.
- **The account of a member goes with the account**: `author_account_id` is a foreign key to
  `user`, `ON DELETE SET NULL`, and the row stays with `member` and no account (`0010`). Before it,
  `0009` empties the ids of accounts already removed, which the key would refuse: a migration of
  its own, made by `drizzle-kit generate --custom`, and no generated file is edited. There is no
  `forget` of an account in the index: nothing called it.
- **One row for one note in one statement**: two issues of one page that carry one note id (two
  places of one team, or one note sent twice) are written once, the first of them. Before, the
  statement failed and wrote nothing of the page. A `POST` of a note id that the site has already
  is not refused: the index keeps the first row, and the store keeps what it keeps today.

### What it does not do, and the measurements

- **A note deleted in a tracker keeps its row** until its site goes. A read cannot tell a deletion
  from a note that a tracker did not list (a read of Linear is bounded). To close it: remove, at a
  read, the rows of the page and the place that the read did not return, once every store says its
  read of a page is complete; or a webhook. Neither is done here.
- Measured on PostgreSQL 17.11 in a local container, 100 000 notes in the workspace on 20 sites and
  100 000 in another workspace: the counts of the 20 sites in one `GROUP BY` answer in 12.8 ms at
  the median (23.5 ms at p95; a parallel scan, the planner's choice for half the table); the write
  added to `POST /feedback`, 0.70 ms; the write of a read of a page of 20 notes, 1.58 ms; 200 000
  rows take 70 MB with their indexes. The counts scan the notes of the workspace: a workspace of
  millions of notes would want counters kept beside them.

## The list of the notes of a workspace (FRU-244)

### The rules, in short

- **`GET /console/workspaces/<id>/notes` reads the index of FRU-237, and nothing else**
  (`console-notes.ts`, `list` of `notes-index-postgres.ts`). A note shows its excerpt of 64
  characters at most, never its text: the text of a note sent to a tracker is not in Fruitback, and
  the one of a note of the worker's store is not copied out of it here.
- **The search finds what the index keeps**: the excerpt, the address of the page, the origin of the
  site, the stage and, for a role with `see-tracker`, the reference (`searched` in the answer says
  which, for the screen to write it). A guest does not see the references, so its search does not
  read them: a word tried in `q` would tell which note carries which reference.
  Each word of `q` (eight at most, 200 characters) must be in one of them, `ILIKE` with `%`, `_` and
  `\` escaped. Never the rest of a text, never a name a reporter typed: neither is kept.
- **Filters**: `site`, `stage`, `place` (`fruitback`, a connector id, or `removed`), `mine` (the
  notes whose author is the account that asks). Anything that is not one of these values is `400`.
- **`since` and `undelivered`, for the views of the bar (FRU-722), on the route of the console only**
  (`queryOf` with `console`; the list of the extension and `/mcp` do not read them). `since` is an
  instant in milliseconds, the notes left at it or after it: the console says the start of « This
  week » on the day of the person, which the worker cannot know. `undelivered=1` is the notes whose
  delivery did not arrive, waiting or given up: their key (connector, site, reference) is one of
  the deliveries of the workspace that `list` reads first, sent as three arrays that `unnest` makes
  into rows, so PostgreSQL hashes them once. It is about the tracker: `403` to a role without
  `see-tracker`, as `place`. `total` and `counts` follow both.
- **Pages of 8 to 50 notes (25 by default), the newest first, after an opaque cursor.** The order is
  the date the worker took the note, then the site and the note ids in their bytes (`COLLATE "C"`),
  so it is total and the same on every server. A cursor is the place of the last note shown, so a
  note that arrives during a walk is not shown twice and pushes nothing out: a newer one is not in
  the walk, an older one is met in its place.
- **`total` counts the filter, every page; `counts.all` and `counts.byPlace` the filter without
  `place`** (the tabs of the screen); `counts.undelivered` the notes of that filter whose delivery
  did not arrive.
- **`counts=none` answers the page with no `total` and no `counts`** (FRU-502, `NoteIndex.page`).
  The counts are a pass over the filter, and the page an index scan that stops: the notes of a
  workspace in the console, read as the list scrolls (FRU-724), keep the counts of their first read
  and ask `counts=none` for each chunk after it. Every other read counts again: a first read, a
  reload, a filter, a status that a person changed.
  `GET /console/admin/notes` takes `counts=none` too, for its `total`. Any other value is `400`.
- **Who reads what**: every role reads the list (`read-feedback`). **Where a note went is about the
  tracker** (`see-tracker`): the place, the reference and its link, the delivery, `byPlace` and
  `undelivered`. A guest gets none of them, and a `place` filter is `403` to it. `mine` reads the
  account of the session. The name of an author is the one its account has now, for a member of
  the workspace only; a member who left is `former-member`, with no name.
- **The guest of one site** (FRU-250): `NoteQuery.sites` narrows the list and every count to the
  sites a guest reads (`AccountStore.reach`), whatever `site` the query names.
- **« Send again »**: `POST …/notes/<note>/retry` (`manage-sites`) finds the delivery of the note
  and asks the route of FRU-122 for a new attempt, which checks the workspace again. A delivery has
  no column for its note: its body, the JSON that was sent, names the site and the reference, and
  the list reads them from the deliveries of the workspace, which are few since one that arrived is
  removed. No migration for that link.
- **« Send again » on the row of a site** (FRU-717): `POST …/sites/<site>/retry` (`manage-sites`, a
  site of the workspace, else `404`) makes due now the deliveries that « Send again » finds on each
  note of the site (`NoteIndex.undeliveredOfSite`, the oldest note first), **100 at most**
  (`SITE_RETRY_LIMIT`), in one write (`AccountStore.retryDeliveries`), and answers
  `{ sent, left }`. **It sends nothing itself**: the loop of the worker does, one pass at a time, and
  a delivery that arrived is gone, so a second press, before or during a pass, makes the same rows
  due again and no note goes twice (test:`sends nothing twice when somebody presses again, before or during the pass`).
  Why 100: the SQL does not set it (the write takes 1.5 to 2 ms for 100 ids, 5 ms for 1 000, 24 to
  28 ms for 5 000, `EXPLAIN ANALYZE`, three runs each). The loop does: it sends 20 deliveries a pass,
  each 15 seconds (`deliverDue`, `DELIVERY_PASS_MS`), oldest `next_at` first. 100 rows made due at
  once leave in about 75 seconds, and the deliveries of the other workspaces due after the press
  wait that long at most. A site with more says `left`, and a press again sends the next 100.
- **An index that does not answer is `503`**, said in the log; a worker with no database has no
  list (`404`).

## The counts of the bar of the console (FRU-711)

### The rules, in short

- **`GET /console/workspaces/<id>/rail` answers `{ sites, notes?, views?: { assigned, new?, undelivered? }, failing? }`**
  (`console-rail.ts`): the counts at the right of the entries of the bar. The console reads it when
  the frame of a workspace mounts and at each change of workspace, never for a screen.
- **Each count is a list the worker already answers, with the same filter**: `sites` the sites the
  caller reads (the `total` of a page of `GET …/sites`), `notes` the notes that are not done nor
  closed and not archived (`GET …/notes?unresolved=1`), `views.assigned` the tasks of the caller
  (`GET …/notes?assignee=me`), `views.new` the notes left since `?since=` of the read (FRU-722),
  `views.undelivered` the notes whose delivery did not arrive (`GET …/notes?undelivered=1`, for
  `see-tracker` only), and `failing` the deliveries of the connectors that did not arrive, of
  notes and of calls of a trigger, as the Connectors screen adds them up from
  `GET …/connectors/<id>/deliveries`. `NoteIndex.frameCounts` reads the notes with `filtered`, the
  condition of `list` itself, so the bar and the Notes screen cannot say two numbers for one list
  (test:`says the total the list of the notes answers for the same filter`).
- **Every role reads it (`read-feedback`)**; a guest counts the sites shared with them and the notes
  of those sites, and gets no `failing`, which is about the tracker (`see-tracker`).
- **An index of the notes that does not answer costs `notes` and `views`**, never the rest, and is
  said in the log: an absent count is not a zero.

### What it costs

Measured in the process, through `handleConsoleApi` with the SQL statements counted, on PostgreSQL 17
in a container: a workspace of 200 sites and 50 000 notes (half of them on one site, one in 40 a task
of the caller, one in 50 archived), 300 deliveries that did not arrive, and 50 other workspaces of
2 000 notes each. 60 calls after 10, three runs:

| Read                                  | Median          | p95             | SQL statements |
| ------------------------------------- | --------------- | --------------- | -------------- |
| `GET …/rail`, an owner                | 12.3 to 17.2 ms | 20.9 to 24.2 ms | 5              |
| `GET …/rail`, a guest of one site     | 8.1 to 13.7 ms  | 12.1 to 19.5 ms | 5              |
| `GET …/notes?unresolved=1`, for scale | 26.3 to 28.1 ms | 37.6 to 53.8 ms | 9              |
| `GET …/sites?limit=24`, for scale     | 13.1 to 18.3 ms | 20.3 to 38.3 ms | 7              |

With FRU-722, on the same workspace with 300 of its notes not delivered (three runs, 60 calls):
`GET …/rail?since=` 15.0 to 16.1 ms median, 17.0 to 19.7 ms p95, 7 statements (the deliveries, then
the count of the notes not delivered in a statement of its own); a guest 7.6 to 7.8 ms, 5 statements;
`GET …/notes?undelivered=1` 11.4 to 11.9 ms; `GET …/notes?since=` 7.6 to 9.6 ms; `GET …/notes`, for
scale, 14.5 to 15.4 ms. Counted in a `FILTER` beside the others, the notes not delivered took 150 ms:
the keys were matched again for each note; in a `WHERE` they are hashed once.

The count of the notes is one pass over the rows of the workspace by `note_index_by_workspace`
(9.1 to 11.4 ms of the plan for 50 000 rows), the pass the counts of the Notes screen already make;
each of its counts is the condition `filtered` builds for the list, with its filter added; the
sites and the deliveries are one statement (0.2 ms). The five statements are the account, the role,
the reach, and the two counts, the last two at the same time. The cookie of better-auth adds its own
reads, as on every route. A workspace of millions of notes would want counters kept beside them, as
for the list.

## The page of one site: seen on the site, oldest open note, 30 days (FRU-721)

### The rules, in short

- **`GET /console/workspaces/<id>/sites/<site>` adds `seen`, `oldestOpenAt` and `recent`**, on the
  read of one site only, never on a list: `seen: { script?, extension? }`, when the widget last read
  a page of the site by each way; `oldestOpenAt`, when the oldest note that is not done nor closed
  was left; `recent: { days: 30, notes, undelivered? }`, the notes of the last 30 days and, for
  `see-tracker`, those of them whose delivery did not arrive. `NoteIndex.siteFigures` reads them with
  `filtered` and its `site`, as the list does.
- **The worker sees the widget from the read of the pins of a page** (`GET /feedback`), which the
  widget sends when it mounts: no call of its own, nothing more for a site to install. The read writes
  the date before it reads the pins, so a site whose notes are « Members only » is seen too, by its
  visitors who read nothing. `script`: no token, from the `Origin` of the site; `extension`: a session
  of the workspace that the worker verifies; anything else writes nothing (`readBy` of
  `app.ts`).
- **At most one write an hour per site and per way** (`site-seen.ts`): the process remembers what it
  wrote, and asks nothing of the database in the hour after; the store writes only a date an hour old
  (`markSiteSeen`), so two processes write once. A read claims its way (a token: the extension; none:
  the script) and the claim is checked only when that way is due; a session that did not verify is
  not verified again for a minute, so a bad token costs one verification a minute. Each memory holds
  10 000 sites and ways at most, emptied past it as in `last-seen.ts`. A write that fails is said in
  the log, and the read goes on. Migration `0055_sites_seen`: two columns of `sites`.

### What it costs

Measured as the counts of the bar (FRU-711), on a site of 25 000 notes of the same workspace, three
runs: `GET …/sites/<site>` 6.5 to 7.5 ms median and 6 statements before, 8.6 to 10.8 ms and 10
statements after for an owner (the dates, the figures, the deliveries and the notes not delivered),
7.1 to 8.6 ms and 7 statements for a guest. The write of a date is one `UPDATE` by the primary key
(0.33 ms), at most once an hour per site and per way; a read of the pins in the hour after costs
nothing more.

## The notes of a whole site, for the extension (FRU-306)

### The rules, in short

- **`check=1` lists the notes of the reader that wait for their verdict** (FRU-734): `toCheck` of
  `NoteQuery`, the predicate `waitsForCheck` that `NoteIndex.toCheck` counts with, so the side panel
  lists what the badge counts. `check` says the stage: with `stage`, or a value other than `1`, `400`.
- **`GET /session/notes?site=<id>&stage=&check=&q=&cursor=&limit=` is the list of FRU-244 for one site,
  with the session of the extension** (`session-notes.ts`). It calls the same `queryOf` and the
  same `NoteIndex.list`, with `site` and `sites: [site]` both set, and answers `{notes: [{note,
  excerpt, page: {url, path}, stage, author, reference?, referenceUrl?, createdAt}], total,
  searched, next?}`. `note` is the id the widget gave the note: the panel opens `page.url` and the
  widget finds the note there.
- **The session is read again in the store** (`sessionWrites`), not only verified: the side panel
  reads several pages of notes, and a session that ended must stop at the next call, as for a write.
- **The site is found among the workspaces of the session** (every membership of an account that is
  not suspended, or the workspace of a pairing) and read with `readsSite`: a site of no such
  workspace is `404`, the answer of a site that does not exist.
- **Less than the console, never more**: no `place`, `mine`, channel, delivery or counts. The
  reference and its link need `see-tracker`, and `searchesReference` follows it.
- **No cache of its own** (`no-store`): the index is the one source, as for the console.

### What it does not do, and the measurements

- The name an author typed cannot be searched: it is not kept (FRU-237). The text of a note of the
  worker's own store is not searched either, though it is in the database: the list reads one
  table, and the same search on every note whatever its place.
- Measured on PostgreSQL 17.11 in a local container, 100 000 notes of the workspace on 20 sites,
  half of them to a REST connector with 200 deliveries that did not arrive, and 100 000 notes in
  another workspace (median, p95, page and counts together): the first page, 29 ms and 42 ms; a
  page after a cursor at the 50 000th note, 33 ms and 54 ms; `site` and `stage`, 13 ms and 19 ms;
  `place`, 32 ms and 59 ms; `mine`, 20 ms and 37 ms; « Send again » before its update, 13 ms and
  18 ms.
- **FRU-717, « Send again » on a site, measured on PostgreSQL 17 in a local container**, through
  `handleConsoleApi` with each SQL statement counted: a workspace of 200 sites and 50 000 notes
  (half on one site), 6 410 deliveries that did not arrive (10, 100, 1 000 and 5 000 on four sites,
  300 spread), and 50 other workspaces of 2 000 notes and 100 deliveries. 60 calls after 10 of
  warm-up, the deliveries given up again before each, three runs: **30 to 49 ms median, 36 to 75 ms
  p95, 7 SQL statements, whatever the number of notes of the site** (5 with no delivery to make
  due). « Send again » on one note, on the same data: 32 to 34 ms median, 6 statements. The time is
  the read of the deliveries of the workspace (`pendingOf`, 11.5 ms for its 6 410 bodies), the same
  read as one note's; then the notes of the site by those keys, and the write. **A page itself is an index-only scan of `note_index_by_date`, 0.08 ms**: the time is the
  counts, a pass over the notes of the workspace. **A search is a pass too**: 295 ms and 386 ms
  for two words, 123 ms and 177 ms for a word found nowhere. A trigram index (`pg_trgm`) would
  take it down; it is an extension, not done here.
- **FRU-502, measured on PostgreSQL 17 in a local container** (190,000 notes: 100,000 in one
  workspace on 50 sites, 10,000 in each of nine others; `EXPLAIN ANALYZE`, three runs):
  - the counts of the workspace, 13 ms to 17 ms, are no longer read on a page that `counts=none` asks;
  - the page of the whole instance, for its administrator, was a pass over every note, 29 ms to
    34 ms, and is a scan of `note_index_by_instance_date` (migration 0040) that stops, 0.08 ms. Its
    `count(*)` is 27 ms, and `counts=none` leaves it out too. Building the index takes 63 ms on
    190,000 notes and 280 ms to 316 ms on 1,000,000. It is a plain `CREATE INDEX`, so it holds the
    writes of `note_index` while it runs, and not its reads (measured: an `INSERT` waits, a `SELECT`
    answers). Not `CONCURRENTLY`: `postgres-migrate.ts` applies the migrations in one transaction,
    and PostgreSQL refuses `CREATE INDEX CONCURRENTLY` in one;
  - **no index for the list of one site**: `note_index_by_workspace` (workspace, site, stage) finds
    the rows of a site of 100 notes in 0.1 ms, and the planner reads a site of 2,000 notes from
    `note_index_by_date`, 0.15 ms. An index of its own would cost each write and save nothing;
  - **no trigram index**: a word found nowhere takes 38 ms to 40 ms on 100,000 notes. `CREATE
    EXTENSION pg_trgm` needs `CREATE` on the database, and the role of the worker is documented with
    `CREATE` on its schema only (FRU-219), so the migration would stop a worker at its start. And
    the search is an `OR` over five columns of two tables, which one GIN index on `excerpt` does not
    serve;
  - `GET /console/admin/workspaces`: at 20,000 workspaces the three sub-queries of a row run 100
    times, after the `LIMIT` (`loops=100` in the plan), not once per workspace. The whole read is
    6 ms, so it stays as it is.
- Two ways that were measured and dropped: the deliveries joined to the notes in SQL (the planner
  read the bodies again for each note, 528 ms for the place of a connector), and the keys of the
  deliveries given to PostgreSQL as a list of tuples (planned as a loop, 298 ms). The deliveries
  are read alone, and matched in the worker.

Mathieu decided on 2026-10-13 that PostgreSQL is always there, self-hosted too: « on a new database,
or on an existing database in a dedicated schema ». Until this ticket the worker wrote in `public`
and refused anything else, so a database shared with another application was out: `user`, `session`
and `account` are names that such a database has already.

### The rules, in short

- **`FRUITBACK_DATABASE_SCHEMA` names the schema, and `public` is the default.** A database of
  today names nothing and changes nothing: a database that Drizzle's own `migrate` made in
  `public` starts with nothing run again (`postgres-own-schema.test.ts`, on PGlite and on 17.11). The name is a lower-case letter or `_`, then lower-case letters, digits and `_`,
  63 bytes at most, not one of PostgreSQL itself (`pg_…`, `information_schema`), and not a key
  word that PostgreSQL prints between quotes (`user`, `order`, `table`: raised in review, since
  `pg_indexes` then prints `ON "user".sites` and the guard of the catalogue reads another text;
  test:`refuses every word that this PostgreSQL prints between quotes, and no other word` reads
  the list from the server). It goes in
  statements between double quotes and is never a parameter, so anything else is refused when the
  worker starts, with the rule and not the value:
  test:`refuses a name that needs a quote, a name of PostgreSQL itself, and one that PostgreSQL
  would cut`. Set with no `FRUITBACK_DATABASE_URL`, it is refused too: it would say nothing.
- **Everything of the worker is in that schema**: its tables, the ones of better-auth, the indexes,
  the sequences, and the journal `__drizzle_migrations`. Nothing is written in another schema:
  test:`signs a person in and keeps a note, in its schema, and changes no table and no row of
  public` compares the catalogue and the rows of `public` before and after, with tables `user`,
  `session` and `sites` of another application in it.
- **The worker sets the search path of each connection, to its schema alone.** `SET search_path` in
  the `onConnect` of the pool (pg-pool 3.14), which the pool waits for before it gives the
  connection to anyone; a connection on which it fails is ended and the call fails, as an outage.
  It was first sent from a listener of the event `connect`, and that was wrong (raised in review,
  measured on 17.11): the pool gives the connection away as soon as the event is out, and when the
  `SET` failed without ending the session the server took the statement of the caller next, in the
  search path of the address. A `CREATE TABLE` landed in `public`:
  test:`serves no statement at all: the one of the caller is refused, and never reaches the server`. What the address (`options=-c search_path=…`), the role
  (`ALTER ROLE … SET`) and the database (`ALTER DATABASE … SET`) say has no effect:
  test:`gives every connection of a pool its schema, whatever the role and the database say`.
  `public` is not in the path, so a name the worker does not have is an error and not a read of
  another application's table.
- **The role needs `CREATE` and `USAGE` on its schema, and nothing else.** No right on `public`, none on the
  database: test:`is enough: no right on public, none on the database, and the worker signs a
  person in`. A schema that is not there is made, which needs `CREATE` on the database; without it
  the worker refuses with what to grant
  (test:`is refused a schema that is not there, with what to grant, and with no name of the role
  (FRU-219)`, `is refused, with what to grant, when it has … alone on its schema`, for `USAGE` alone and for
  `CREATE` alone). Both rights are asked together: with `CREATE` and no `USAGE`, PostgreSQL 17.11
  leaves the schema out of the search path, and the worker said that a pooler had lost the session
  (raised in review).
- **No database is moved by the worker.** A worker in `public` that names a schema finds that
  schema empty and makes its tables there: the ones of `public` are left as they are, and so is
  what they hold. Moving is `ALTER TABLE … SET SCHEMA`, by hand, the journal too.
- **`forget`, the copy from SQLite and the snapshots follow the schema.** `snapshot-pg.sh` takes
  `PGSCHEMA` and dumps that schema alone; the restore drill does it on a database that holds a
  table of another application, and checks that the restored database does not.

### The reasons, and what was measured

- **The migrations are not generated again per schema: `"public".` is replaced when a statement is
  applied.** `drizzle-kit` writes the schema in every foreign key (`REFERENCES "public"."user"`) and
  nowhere else, and has no option to leave it out. `inSchema` replaces `"public".` by the schema of
  the worker, in each statement, and does nothing for `public`. Two guards hold what that rests on:
  test:`names « public » in the migrations only where a statement names a schema` fails the day a
  migration holds the word elsewhere (a default, a comment, a string), and
  test:`keeps each foreign key in its schema: a row of public cannot stand for one of its own` reads
  the catalogue: no constraint of the schema points out of it. Without the replacement, on a shared
  database, a session of the worker would reference the `user` of the other application.
- **The journal holds the digest of each file as it is written**, not of what was applied
  (test:`writes in its journal the digest of each migration as its file is written`). One build then
  reads the journals of two schemas the same way, and a database made by Drizzle's `migrate` in
  `public` is read as before.
- **The worker applies the migrations itself**, as `PgDialect.migrate` of Drizzle 0.45.4 does (read:
  pg-core/dialect): the journal table, the last row by `created_at`, each migration whose date is
  later, in one transaction. Two differences: the schema is made only when `pg_namespace` does not
  hold it, and the journal is in the schema of the worker where Drizzle puts it in `drizzle` unless
  told. The guards of FRU-181 (the lock, the adoption of what the tool of before made, the refusal
  of what would be skipped) read the same schema.
- **The lock of the migrations is on the database, not on the schema.** Two workers in two schemas
  of one database migrate one after the other. That costs a wait at a first start and no more.
- **Two workers in one database do not see each other**: test:`do not see each other: each has its
  tables, its journal and its people`. A person of one is not a person of the other, and each
  journal holds its own rows.
- **Played backwards.** Without the `SET search_path`, seven tests of `postgres-own-schema.test.ts`
  fail; without the replacement of `"public".`, ten do.

### What it does not do

- **It does not keep the role from reading the rest of the database.** The worker names no other
  schema, and PostgreSQL decides what a role may read: `USAGE` on `public` is given to every role
  by default. `docs/self-hosting.md` says what to revoke; `SECURITY.md` says what it means. Since
  FRU-266 the worker writes one line in its log when it migrates while its role may use `public`.
  A warning and not a refusal (decided on 2026-10-13, on delegation of Mathieu): an operator may
  share a database on purpose.
- **It does not work through a pooler that shares sessions.** The search path and the advisory lock
  are the state of a session. Measured with PgBouncer 1.26.1 (FRU-267, `apps/worker/pgbouncer/trial.sh`):
  session mode keeps both, and two workers start together; transaction mode gives the search path to
  the next client, loses the lock of the migrations (the unlock runs on another connection and the
  lock stays held), and two workers that start together on an empty schema migrate at once and fail.
  The guard of the search path did not see it in those runs: every connection of one worker sets the
  same path. `docs/self-hosting.md`, « Behind a connection pooler », has the table. **Since FRU-335
  `migrate` names the pooler**: it refuses when the session that takes the lock held it already for
  another client, or when a step runs in another session than the lock (`pg_backend_pid()`), and warns
  when the unlock answers `false`. None of the three can fire when one connection is one session, so
  a worker without a pooler or in session mode never says it. The checks are samples: one worker alone
  behind transaction mode gets the same session each time, and is not told. Measured: two workers
  together, 19 out of 20 runs named the pooler and none migrated twice.
- **It does not move a database from `public`**, and does not copy from one schema to another.
- **PGlite holds one schema per case as before.** The tests that need two roles, two schemas of one
  database or a setting of the database run on a real server (`test:postgres`, in the CI job `postgres`).

## Rotation, and the grace that is not a clock (FRU-61)

A refresh token that never changes is a thirty-day password. A copy taken from a browser profile
stays good for the rest of that month, and nothing observes the theft. Rotating on every refresh
makes its use **visible**.

It does **not** make the copy useful for at most one cycle, which is what this paragraph said until a
reviewer read it properly. A refresh token is a bearer credential and whoever presents it is served.
Inside the grace each presentation of the spent token revokes the successor the one before it
minted, so it is the **last** presenter who ends up with the live chain: a thief who gets in after
the real client takes the session and the client's own token is revoked under it. The first version
of this paragraph said _first_, which is the opposite of what the code does. Measured, and kept as a
test — test:`serves whoever presents last inside the grace, until the earlier holder comes back`. What rotation guarantees is that the two cannot both
keep the session quietly, which is a detection property and not a lifetime one.

### The ticket asked for a replay window. Two measurements said no.

The ask was that a rotated token stay accepted for _a few tens of seconds_ and hand back **the same**
successor, so a client whose answer was lost lands on its feet.

Neither half survived contact:

- **The same successor cannot be handed back twice.** Only its SHA-256 digest is stored, which is the
  property that makes a copy of this database useless — and `session.test.ts` reads the bytes SQLite
  wrote, the `-wal` file included, to prove it. Answering the same token again means keeping it in
  the clear, or encrypting it with a key and reviewing a second piece of hand-written cryptography.
- **A few tens of seconds is far too short for this client.** The extension retries a failed refresh
  after `RETRY_DELAY_MS`, which is five minutes. A window of thirty seconds would expire before the
  only retry it exists to catch.

### What replaced it: usage, with a ceiling

**A predecessor is retired the moment its successor is used**, and that needs no clock at all — a
successor being presented is proof the client received it. Until that happens the predecessor stays
usable, because the client may be holding nothing else.

The ceiling is for the case that has no such proof: the answer was lost, so the successor will never
be used by anybody. `ROTATION_GRACE_SECONDS` bounds how long the predecessor then stays live, and it
is **derived** from the extension's own worst case — `REFRESH_MARGIN_MS + RETRY_DELAY_MS` — rather
than chosen. A test reads both out of `apps/extension/src/session.ts` and checks the sum, because
either of them moving would leave a window too short for the retry it was written for, with both
suites still green on their own.

A retry inside the ceiling rotates **again** and revokes the successor nobody received, so one token
never has two live successors.

### Reuse is the signal, and the chain is the answer

A revoked token presented while something in its **chain** is still live: two parties hold tokens
from one chain, so one of them copied theirs. Every live token in the chain is revoked, not only the
one presented — a thief who keeps the session while the victim is locked out is the outcome worth
preventing.

The test was `revoked && rotated` for two rounds, and it was wrong twice over. It read a logout as a
replay — revoking a token whose refresh answer was lost marks exactly that combination with nobody
having replayed anything — and it missed the case that mattered, where the token a thief leaves
revoked under the client was never rotated at all. Asking the chain is stricter _and_ simpler:
after a logout nothing in the chain is live, so a logout stops reading as a replay on its own.

Both mistakes were raised in review, one round apart. See _the hole the grace left_ below for the
second, which is the one that cost something.

The same review found the defect underneath: **`revokeSession` revoked only the row it was handed.**
After that lost answer, a logout ended the predecessor and left its successor live for the rest of
the thirty days — held by nobody, revocable by nobody. Log out now revokes the chain, and its return
value still describes the presented row alone, so a second log out keeps reading as "nothing live".

The chain is **named**, not walked. `root_hash` carries the head's hash down every successor, so
ending a session is one indexed `UPDATE ... WHERE root_hash = ?` however long the chain is.

It was a walk first, forward through `predecessor_hash`, and that is the version a reviewer measured
properly. A walk is linear in the chain — 10 microseconds a link — and the chain has no bound but
`expires_at`: the first estimate said 5,400 rows by assuming the extension's eight-minute cadence,
which nothing enforces. A holder refreshing at the rate limit reaches hundreds of thousands inside
thirty days, and one logout or replay then held the database for seconds inside `BEGIN IMMEDIATE`.
Measured before and after, on the same chains: 605 ms over 60,000 rows became 6.4 ms, and 42.7 ms
over 5,400 became 0.6 ms.

`predecessor_hash` stays, because retiring a predecessor when its successor is used needs exactly
that one hop. What went with the walk is the `seen` set that kept an operator-edited cycle from
spinning inside a transaction — a statement cannot loop.

One place differs in behaviour rather than in cost. The grace branch drops the successors nobody
received **while the token presenting itself stays live**, so it passes that token as `keep`. Removing
it failed no test at all until test:`takes a third presentation inside the ceiling, not just a second` was
written — the ceiling allowing more than one retry was a property this file promised and nothing
held.

The caller is told nothing about any of it. `gone` and `reused` answer the same `401`, the way the
two pairing failures do — a reply that told a replayer their copy was genuine would confirm they had
the right kind of secret.

### What it does not change

**The successor inherits the predecessor's expiry.** Rotation shortens what a leaked token is worth;
it does not lengthen a session. Thirty days from pairing stays thirty days, and `SECURITY.md` stays
true without an edit to that row.

### The cost, stated

Inside the grace, somebody holding a stolen predecessor can rotate it and revoke the successor the
real client received — logging the reviewer out. The thief already holds a working refresh token, and
without rotation they would hold it silently for thirty days.

They do **not** get "at most one cycle" — this paragraph said so after the sentence above had already
been corrected, which is how a claim survives being disproved: it was written twice. The thief keeps
the chain and can go on refreshing. What the reviewer gets is the only thing rotation can give them,
and it is not small: their own next refresh fails, so they find out. Without rotation nothing ever
tells them.

There was a case where even that did not hold, and closing it changed what counts as evidence.

### The hole the grace left, and the discriminator that closed it

Raised by a reviewer and reproduced. A thief copies `A`; the client refreshes `A -> B1`; the thief
presents `A` inside the grace, so `B1` is revoked and `B2` minted. The client then presents `B1` —
revoked, `rotated_at` NULL, the orphan state — which answered `gone` **without revoking the chain**.
The client was locked out, `B2` went on refreshing for the remaining thirty days, and nothing
anywhere recorded that one chain had two holders. `SECURITY.md` promised the opposite.

The first answer to this was that the orphan branch is deliberate: a revoked token that never rotated
is a credential that was only ever in flight, and revoking the chain when one appears lets anyone who
intercepted a single lost answer end the session at will.

That reasoning weighed the wrong two things. Reading a response body already implies a position from
which the session can be taken outright, so the denial of service is a capability an attacker who has
it does not need — while the behaviour it protected left a thief with a live chain and no signal to
anybody.

So the test is no longer the row's own state. **Revoked, with something still live in the same
chain, is the leak signal**; a chain with nothing live left is an ended session and answers `gone`.
`root_hash` is what makes that one indexed lookup rather than a walk, which is the second time this
column paid for itself.

It is stricter and simpler than `revoked && rotated`, and it drops that predicate's awkwardness: a
logout no longer reads as a replay, because after it nothing in the chain is live. The cost is
written into `SECURITY.md` rather than left implicit, and the two tests that encoded the old answer
were rewritten rather than deleted — test:`ends the chain when an orphan is presented and something in it
is still live`, and test:`serves whoever presents last inside the grace, until the earlier holder comes
back`.

## A session on a worker that serves several clients (FRU-95)

The lock of the Cloud, and of a self-hosted worker with several clients. Until here, sessions and a
client map were refused together at boot.

- **A session belongs to one workspace.** The operator names it when the code is minted
  (`pair --workspace acme`), the pairing row keeps it, the session copies it, and every rotation
  copies it again. It is a column of `pairings` and of `sessions`, added by the third migration of
  `session-sqlite.ts`. A row written before has none: that session belongs to a single-client worker.
- **One key, and a claim.** The ticket asked: one signing key per workspace, or one key and a
  workspace claim checked on every read. One key: a key per workspace is a secret per tenant to mint,
  store and rotate, and the claim is checked anyway. The access token carries `ws`. Every session
  token of every workspace verifies under the worker key, so **the signature proves nothing about
  the workspace**, and `verifyForClient` in `app.ts` compares `ws` with the workspace of the client
  after the signature. Mutated: without the comparison, six tests of `workspaces.test.ts` fail.
- **The site's own key first.** A client that mints its own tokens (`identitySecret`) keeps doing so.
  A token is tried with that key, then as a session token. A client whose own key **is** the worker
  key would verify every session token as its own and skip the comparison, so that is refused at
  boot.
- **The relay needs no change.** It sends the session token of the stored endpoint, and the worker
  is what refuses a client of another workspace. The test sends both reads from a page origin and
  from an extension origin.
- **What stays refused.** Sessions with a client map in which no client declares a workspace: a
  session there reaches nothing. And `pair` with no workspace on a worker that has some, or with a
  workspace no client declares.
- **What `/health` says is unchanged.** It counts open reads and names no client, and a workspace is
  the same kind of fact as a client id.
- **A site sends to a list of places, and a member chooses one for a note** (FRU-123).
  `Site.destinations` is ordered and holds five at most (`site_destinations`). The first one is where
  the client routes, so a site with one place works as before. **A read asks each place**, with one
  cache entry for each: Linear finds a note by its team. `GET /feedback` answers `destinations` after
  the cache, **never in the cached answer**, and only to a session whose role has `see-tracker`
  (`seesTracker`, the role is read at each request). A place has an opaque id (`destinationId`) and a
  label that the worker writes from the tracker. The choice is `POST /feedback?destination=<id>`:
  the body stays the note, and the relay carries a query. **`verifyForClient` says `session` only for
  a token that the worker key verified**: a site can write a workspace in its own tokens.
- **`GET /feedback` answers `identified: true` to a reader whose token it verified** (FRU-112), so
  the composer of the widget asks for no name that `attributionFor` would replace. `signsNotes` asks
  `verifyForClient`, like the write path, so a token of the site counts like a session. Asked at each
  request and **never in the cached answer**, like the places. On a public read a token that does
  not verify is not refused, as before: the read answers, without the field. **One bit**: the name,
  the address and the account id of the token are not in the answer, because the page reads it in
  team mode.

## A domain a workspace proves, for the previews of a site (FRU-103)

### The rules, in short

- **`domain-proof.ts` holds the proof, and asks the DNS through a `TxtResolver` it is given.** The
  routes take `RequestContext.resolveTxt`, the timer takes `systemResolver`. **No test asks a real
  DNS**: `domain-proof.test.ts` hands a double to every call, and the default of its harness throws.
- **The value of the record is computed** from the workspace id and the domain, never kept: a domain
  removed and added again is proven by the record still in the zone.
- **Three answers, not two.** `missing` is the DNS answering without the record (`ENOTFOUND`,
  `ENODATA`, or other records); `unknown` is a DNS that did not answer, and it changes nothing but
  `checked_at`. A proof is lost at the first `missing` after it was proven, or after
  `PROOF_GRACE_MS` with no `found`. The first moment of a loss stays.
- **Only a proven domain is asked again by the timer** (`server.ts`, every ten minutes, twenty
  domains a pass, each one every `RECHECK_MS`). A pending domain is asked when an admin presses
  « Check » in the console, at most once in `CHECK_AGAIN_MS`.
- **`previews_site_id` says what an admin asked, and holds only while the proof does.** It survives a
  loss, so a record that comes back covers the previews again with nothing to do. `GET /session/sites`
  lists `previews` for a site only from a domain that is proven at that moment.
- **The domains are a table of their own**, not a column of `sites`: the tables that
  `migrate-to-postgres` copies stay the ones of `COPY_SCHEMA`. A SQLite file that holds a domain is
  refused by the copy, with what to do, rather than copied without it.
- **The PostgreSQL migration is `0003_domains`**, generated.

## Several client sites

### The rules, in short

- **`FRUITBACK_CLIENTS` maps a `clientId` to a team, a project and the origins that client may be
  embedded on** (FRU-15). Configured, a client has to be named on **both** paths — the `client`
  parameter on a read, `note.client.id` on a write — and an unknown one is refused. A read that named
  nobody used to answer with every note on that URL.
- **`normalizeClientId` runs before the id is used for anything.** It picks the route, builds the
  `fruitback:<id>` label of the issue, is the client a read compares each note with, and keys the cache. Normalising it for the route alone
  put a note in the right team under a label its owner's clean read never asked for: authorised at
  both ends, invisible in between.
- **`resolveClientIp` is security-relevant.** The client IP is the entry `TRUSTED_PROXY_HOPS` from
  the **right** of `X-Forwarded-For`. Reading the leftmost entry makes the rate limit bypassable with
  one header. **Do not write that each proxy appends**: nginx with `$proxy_add_x_forwarded_for`
  appends, while nginx with `$remote_addr`, Traefik and Caddy replace the header (measured, FRU-50).
  The self-hosting guide depends on the difference.

## « My account »: the name and the ways to sign in (FRU-249)

### The rules, in short

- `POST /console/me/name {name}` names the person of the cookie, and nobody else. `readPersonName`
  of `accounts.ts` is the one rule: one line, 1 to 80 characters, NFC, no control, format, private
  or unassigned character.
- A rename writes the new name on the live sessions of the person and on their codes that wait
  (`renameSessionsOf` of the session stores): each extension signs it from its next access token. A
  name read from the account at each refresh was tried first, and dropped: it would also have
  replaced the name an operator gave a pairing of the `pair` command, for a person who never chose
  one (the E2E suite caught it).
- `GET /console/me/sign-in` lists the ways; `POST /console/auth/link/<provider>` starts a link by a
  navigation (a form), because WebKit keeps no cookie of the state from the answer of a `fetch`
  (FRU-147); `DELETE /console/me/sign-in/<provider>` unlinks one. A link that did not start, or that
  was refused, comes back to « My account » with `?provider=<provider>&error=<code>`: the provider is
  the one of the path, a closed list, and the console names it (FRU-416). A link to confirm comes
  back with `?confirm=<provider>` (FRU-415).
- The worker decides whether a provider may go, not better-auth: its count of rows does not see the
  link of the e-mail, which has none. So better-auth is set to `allowUnlinkingAll`, its own
  `/unlink-account` stays closed, and `signInMethods` of `auth-routes.ts` refuses the last way.

## The look of the console, kept with the account (FRU-716)

### The rules, in short

- `POST /console/me/appearance {appearance}` keeps the look of the console of the person of the
  cookie, and nobody else, as `/console/me/locale` keeps the language. `{appearance: null}` takes it
  away: the default look. No `appearance` at all is `400`, as no `locale` is.
- A write is a whole appearance: the eight fields, each a value of `APPEARANCE_CHOICES` of
  `appearance.ts`, and no other field (`readAppearanceChoice`). Anything else is `400
  invalid-appearance`. `apps/console/app/appearance-account.test.ts` holds the lists of the console
  and of the worker together.
- It is the column `appearance` of `user` (`jsonb`, migration `user_appearance`), an additional
  field of better-auth with `input: false`, as `locale`: the comparison of `auth-schema.test.ts`
  with the migration of better-auth holds it. Empty for every account of before: no row moves.
- `GET /console/me` answers it in `account.appearance`, read by `appearanceOf` beside the
  memberships: one query by the primary key, at that route alone. `account(id)`, which every route
  reads, does not read it, so no other answer carries it. A read gives back what was kept; the
  console reads each field again, and a field it no longer knows is its default.

## The short name of a workspace (FRU-715)

### The rules, in short

- **A workspace has a short name**, the `acme` of `/w/acme` in the console: `organization.slug`,
  which better-auth already holds unique. `workspace-slug.ts` holds its rule: `[a-z0-9-]`, 3 to 40
  characters, a letter or a digit at each end (`readWorkspaceSlug`), and none of `RESERVED_SLUGS`.
  An id always holds a `_` (`newId`), a short name never does: the console tells them apart.
- **The short name is an address of the console only.** Every route names the workspace by its id,
  and no route reads a short name. `GET /console/me` answers `slug` for each workspace, and
  `formerSlugs` when it left some, newest first. The links that the worker writes (mails, the ways
  back of OAuth) name the id: the console replaces it with the short name on arrival.
- **A new workspace gets the short name read in its name** (`slugFromName`: no accent, one `-` for
  anything else, 35 characters at most), alone when it is free and is no reserved word, else with
  `-` and 4 random letters or digits (`freeSlugFor`, 5 tries, then 8 of them unasked). The three ways
  to make one choose it so: the store, the route through the plugin, and the administrator.
- **`POST /console/workspaces/<id>` takes `slug` beside `name`**, for an owner or an admin. The
  short name is written first, by `setWorkspaceSlug` in one transaction: a name another workspace
  holds is `409 slug-taken`, and the name of the call is not written either. Then the plugin writes
  the name, and answers the workspace with its short name. A plugin that does not answer then is
  `502`, with the new short name kept and the name of before: « Save » sent again writes the name
  alone, the short name being already the one kept.
- **A name a workspace leaves waits 30 days** (`FORMER_SLUG_DAYS`), a row of
  `workspace_former_slugs` with the instant it is free (`until`): it still opens the workspace, no
  other workspace takes it, and the workspace takes it back at once. 5 at most by workspace
  (`MAX_FORMER_SLUGS`), the newest; a sixth one frees the oldest. A row past its `until` reads as
  no row, and the next change of a short name, on any workspace, deletes it: no sweep of its own.
- **Two changes at the same moment**: a check reads either the short name of before or its row in
  `workspace_former_slugs`, as both are written in one transaction. Two workspaces that ask for one
  free name both pass the checks, and the unique constraint refuses the second write: `taken`.
- **Migration `0063_workspace_slugs`** makes the table and gives every workspace of before the short
  name read in its name, the same reading in SQL (the accents of Latin-1 only): the oldest workspace
  that reads a name gets it, the others, and a reserved word or less than 3 characters, get 8
  characters of the md5 of their id after it. `workspace-slugs-migration.test.ts` holds the reserved
  words of the SQL to `RESERVED_SLUGS`.

### Why not a 301 of the server

The ticket asks that `/w/<id>` redirects to the short name with a `301`. The console is static files
that nginx serves (`console.md`): no server knows which short name an id has, and only a member may
learn it. A `301` would need a route that maps an id to a short name for anybody, or nginx asking the
worker with the cookie at each page. The console does the same for the person: it opens the
workspace at the old address and replaces it in the history (`navigate(…, { replace: true })`),
with the rest of the path, the query and the hash. The old address stays in no history, as after a
`301`.

## A provider of another address, confirmed (FRU-415, step 1)

### The rules, in short

- **better-auth links a provider account whose address is not the one of the account**
  (`accountLinking.allowDifferentEmails`), and **writes no row on the way back**: `guardLink` of
  `provider-link.ts` runs in `user.validateUserInfo`, before better-auth writes, and answers a code.
  It refuses `email_not_found`, `email_not_verified`, `account_already_linked_to_different_user`,
  `email_already_used` and `provider_already_linked`, or keeps the link as pending and answers
  `link_needs_confirmation`, which `confirmInstead` of `auth-routes.ts` turns into `?confirm=`.
- **A sign-in is not a link.** better-auth also calls `validateUserInfo` with `link-account` when a
  sign-in joins a provider of the same verified address (FRU-97). `guardLink` acts only when the
  state of the call has a `link` (`getOAuthState`), which only `/link-social` writes.
- **The session that started the link is in the state**: the `before` hook `markLinkStart` writes its
  id with `addOAuthServerContext`, which no request reaches. A link with no such id is refused
  (`link_not_started`).
- **The pending link is a row of `verification`**, `fruitback-link:<user id>`, one per person, for
  `PENDING_LINK_MS` (the life of the state of better-auth). `/console/me/sign-in/pending` reads it
  (`GET`), confirms it (`POST`, spent by `consumeVerificationValue`) or cancels it (`DELETE`), for
  the session of the state only. The confirmation reads every condition again, writes the row of
  `account` with the id of the provider account, and sends the alert (`providerLinkedMessage`).
- **The id of the provider account is read by the provider's own `accountSubject`**, as better-auth
  reads it on the way back (`oauth2/account-key.mjs` of 1.7.10): a sign-in later finds the same row.

### Why a confirmation on the way back, and not before the redirect

The console cannot ask « Link the Google account x@y? » before the provider: the address is known
only once the person has chosen an account there. So the way back keeps the link, and « My account »
asks then, before anything is written. better-auth has no step between « read the provider » and
« write the row », so the worker refuses the write with a code of its own and writes the row itself
on the confirmation. A second round trip to the provider, after a « yes », would have let better-auth
write the row, for one more page at the provider and a link that could change account in between.

### Why a `POST` now

A `GET` that starts a link changes something. A page of another site does not start one
(`Sec-Fetch-Site`), and sends no cookie of the session anyway (`SameSite=Strict`). A page of the same
site sends the cookie with a navigation. Before FRU-415 that page could link only **the provider
account that the browser is signed in to, for the address of the account**: what a sign-in did
already. With another address allowed, it would be a forced link. A form `POST` carries the `Origin`
of the console, which no other page sends; the confirmation and the alert stand behind it.

## The other addresses of an account (FRU-450, step 2 of FRU-415)

### The rules, in short

- **The primary address stays `user.email` of better-auth**, the one of `reporter.email`, of the
  messages and of the extensions. The others are rows of `account_emails` (`account-emails.ts` for
  the routes, the store of the accounts for the statements): `providers` (who gives it, verified) and
  `verified_at` (Fruitback proved it). A row with neither is deleted. The primary address has a row
  only when a provider brought it, or when it was primary before another one.
- **One address, one account**: the key of `account_emails`, and the trigger of
  `0033_one_owner_per_address` against `user.email` of another account (a custom migration, as
  `0016_first_admin`), under a lock of the address. Every reader of « whose address » asks
  `ownerOfAddress`.
- **An address added by hand waits in `verification`**, under `fruitback-email:<token>`, for
  `VERIFY_ADDRESS_HOURS`, and is nobody's while it waits. The link is `<console>/verify-email#<token>`;
  `POST /console/me/emails/verify` spends it for the account that asked only, read before it is spent.
- **better-auth knows one address per account**, so the worker translates at three places: a sign-in
  link to another address is the link of the primary one, sent there (`sendLink`); an acceptance or a
  refusal of an invitation sent to another address names the primary one for the call
  (`asPrimaryAddress` of `auth-organization.ts`); the list of the invitations of a person adds the
  ones of their other addresses (`listUserInvitations` in the process, with `query.email`).
- **A provider's address is followed in `validateUserInfo`** (`keepAddressOf` of `provider-link.ts`):
  at each `sign-in`, and at a sign-in that joins a provider of the same address (FRU-97). A failure is
  logged and does not stop the sign-in. A link writes it at its confirmation.
- **The `create` hook of `user` refuses an address of another account** (`email_already_used`), so
  a provider that gives one makes no second account.

### Why the invitation names the primary address for the length of the call

better-auth compares the address of the invitation with the one of the session, and its acceptance
runs its own hooks, limits and transaction. Writing the member and the status here would have copied
that code; the primary address for one call keeps it, and the invitation gets its own address back in
a `finally`. An acceptance runs alone in its workspace (`oneAtATime`), in one process. A process that
stops between the two writes leaves the invitation with the primary address of the same account:
nobody else can accept it, and the list shows the primary address. A column on `invitation` for the
address of before would undo that, for a migration of a table of better-auth: not taken.

- **An unlink whose last write failed** leaves its provider on an address; the list of the addresses
  (`addressesOf`) takes away every provider that is no longer linked, at its next read.

### Why the primary address of a provider blocks its unlink

Decision of Mathieu, 2026-10-25: an unlink takes the address of the provider away, unless Fruitback
proved it too, and never the primary one. When the provider alone proves the primary address, the
worker refuses (`409 primary-address`) rather than leave an account whose primary address nothing
proves. An address that the account had before a provider gave it is not brought by the provider, and
does not block: an account made by a link, then linked to Google with the same address, unlinks Google.

### Not done

- **No export of an account exists** in the worker or the console. `privacy.md` said that « its
  export » covered the address; it now says what covers the addresses: « My account », the deletion
  of the account and `forget --email`.

## « Last seen » and the label of a browser (FRU-249)

### The rules, in short

- `last_seen` holds one day per membership (`member_id`, cascade): the day of UTC, as `YYYY-MM-DD`.
  `seen` of `last-seen.ts` writes it from a call of the console in a workspace and from a refresh of
  an extension for it, at most once every ten minutes per process (`REMEMBER_MS`: not the whole
  day, because another replica may have seen the member leave); it never fails the call.
- Only `manage-members` reads it, by `GET /console/workspaces/<id>/members/seen`. It is not added to
  the answer of `list-members` of the organization plugin, which every member reads.
- `session.browser` is written by the `create` hook of a session, from `browserLabel`: a family and a
  system of two closed lists, « A browser » when the family is not one of them.

### Why a day

The screen of the mock-up says « Now », « 1 h ago ». A day serves it as « Today », « Yesterday »,
« 3 days ago », says less of when a person works, and costs one write every ten minutes at most instead of one a
call, a write that changes no row when the day is the same.

## The databases of the tests on PGlite (FRU-339)

### The rules, in short

- A test process starts PGlite from `INITDB_FILE` of `pglite.fixture.ts`, the data folder that
  `initdb` made: 0.2 s instead of 0.7 s. The first process that finds no file writes it, under
  `node_modules/.cache`, with the version of PGlite in its name. test:`is written by the first instance, and starts as one that runs initdb`
- `createPgliteDatabase` (and `databaseOn`) gives an empty `public`, as before. A case on the
  migrations, the catalogue, or a database of before takes it.
- `createMigratedPgliteDatabase` (and `migratedDatabaseOn`) gives `public` with every migration
  applied and no row. `worlds()`, the conformance suites of the stores, the sessions and the accounts,
  and `MIGRATED_DATABASES` of `auth.fixture.ts` take it. On the real server of the CI job `postgres`,
  the same suites take `createMigratedRealDatabase` (FRU-480): a copy (`CREATE DATABASE … TEMPLATE`)
  of one database that the process migrated once, instead of an empty one where each case applied
  every migration again. The first copy waits until no connection is left on that template
  (`noClientLeftOn`, FRU-196): a copy refuses a template that one is still on.
- Between two cases it empties every table but the journal (`DELETE` with the triggers off, and each
  owned sequence back to its first value, as `TRUNCATE … RESTART IDENTITY` did), and sets the session
  back (`RESET ALL`, temporary tables, advisory locks). When a case changed the schema (an event
  trigger sees any `CREATE`, `ALTER`, `DROP`, `GRANT` of the case) or a row of the journal, it
  empties `public` and applies the migrations again. test:`gives no row of the case before, in any table, and the identities start again`
  test:`gives no state of the session of the case before: settings, temporary tables, advisory locks`

### Why

Applying the migrations on PGlite took 50 ms a case, and emptying `public` 14 ms more: a third of the
time of the suite, and the dry run of the mutation pass runs every test file in a process of its own
(FRU-336). FRU-480: `TRUNCATE` of the 36 tables took 20 ms a case, and the read of the
whole catalogue of `public` that told whether a case changed it 7 ms: 34 s of CPU of the suite. A
`DELETE` takes 1 ms, and reading the setting of the event trigger and the journal well under 1 ms. The store under test still calls `migrated`, and the first case of each process applies
every migration on an empty database with `migrate` of `postgres-migrate.ts`. test:`is the database that migrate makes on an empty one, with every migration in its journal`

## The files of a note, in transit (FRU-331)

Decision of Mathieu of 2026-10-20 on FRU-198: **Fruitback stores no file, the ticket of the tracker
does.** `attachments.ts` is the mechanism, `SECURITY.md` says what is protected and on what condition.

### The rules, in short

- **A file waits for its note, 7 days at most** (`ATTACHMENT_TRANSIT_DAYS`). `expires_at` is written
  with the row, a row past it reads as absent everywhere, and `sweep` deletes it: on each new file
  and on each pass of the deliveries. Nothing else is needed for the promise to hold: a sweep that
  does not run leaves bytes that no route reads.
- **The ids travel in the query of `POST /feedback`, never in the note.** The note is the round trip
  of the description of the issue (`contract.md`): an id in transit there would be a dead word in the
  tracker for ever. The relay of the extension carries a query, so the body stays the note. A batch
  takes no file: its query could not say which note a file is of.
- **A store says whether it takes files** (`attachments: true`, `attachmentsFor` for the routed store),
  as it says whether it takes a reply. The worker's own store (« Kept in Fruitback ») and GitHub take
  none: `409 attachments-not-taken` on the file and on the note, `canAttach: false` on the read.
- **Linear takes the bytes before the issue exists.** `fileUpload`, then a `PUT` to the address it
  gives, then `issueCreate`, then `attachmentCreate` with the subtitle `Fruitback`. A failure before
  the issue throws `StoreError`: `502`, the files stay, the widget sends both again. A failure after
  it is `lost`, never a throw, or the note would be written twice. A read shows the attachments with
  that subtitle only.
- **A REST address gets an address of one hour for each file, signed at each attempt**
  (`withSignedFiles`). The queue keeps ids, never an address: an attempt a day later must not carry
  one that ended. The signature of the delivery covers the body that carries them. The file goes one
  hour after the `2xx`: the receiver may read it after it answered.
- **The routes of the files live in `attachment-routes.ts`**, not in `app.ts`: `POST /attachments`,
  the signed read, and what a note of `POST /feedback` takes (`takeFiles`, `legacyAttachment`,
  `settleFiles`). `app.ts` hands them the route of the site, who writes (`writerIn`) and the stores
  of the request. A review reads every check of a file in one file (heavy review of #427: `app.ts`
  was too large for it).
- **The one read of a file needs a signature of this worker** (`verifiesSignedRead`): no route reads a
  file for a member or a page. A file that no note took is no file of a delivery, and answers `404`
  even signed.
- **The table keeps its name, `screenshots`.** A rename is a prompt of `drizzle-kit` that nothing
  answers in a script, and the name costs nothing. Its migration `0023` adds the columns, then one
  statement that is not generated (its header says which) changes the rows of FRU-44: each one
  ends 7 days after it, and is marked `before_transit`.
- **A picture of before counts for nothing in what an account holds** (`heldBy`, heavy review of
  #427): an account with 50 of them got `transit-full` for 7 days with no file sent. The marker is
  a column that the migration sets, not the prefix `shot_` of the id: nothing in the code then
  depends on the form of an old id to count the quota.

### The reasons, and what was measured

- **Why an address and not multipart, for REST.** Multipart would change the contract of every
  receiver (a JSON body, signed as a string), make each retry send every byte again, and keep the
  signature over a body that a receiver must rebuild from parts. An address keeps the body JSON, the
  signature as it is, and the bytes out of the queue. Its cost is that the worker answers a file to
  whoever holds the address for one hour: the address is only in the signed body, sent over https to
  the address the workspace chose, and it answers as a download with no CORS header.
- **Why GitHub takes none.** The REST API of an issue takes `title` and `body`, text only (the
  documentation of « Create an issue », read on 2026-10-21). The upload of github.com answers a
  browser with a cookie, not an App. A commit of the file in the repository (`PUT /contents`) would
  keep a person's capture in the history of the code, where no transit can end. The console says it
  on the row of GitHub. **Not measured on a real repository**: no App of a test repository exists.
- **Linear is not measured on a real workspace either.** The shapes are the ones of the guide of
  Linear (« How to upload a file to Linear »: `fileUpload(contentType, filename, size)`,
  `uploadUrl`, `assetUrl`, `headers`, a `PUT` from a server with `Content-Type` and
  `Cache-Control`), played against `linear-stub.fixture.ts`. The guide names `attachmentCreate` for an
  issue only in passing; its limit of size is not written there. A first note with a file on a real
  workspace is the measurement this lacks.
- **The rows of before** named no note: the note named `GET /screenshot/<id>`, which is gone. **The
  migration deletes none** (arbitration of 2026-10-21 on the reviews of #427): every row ends 7 days
  after the migration, whatever its age, and the sweep removes it then. Two versions deleted rows
  first, by age, then by a match of their id in `seeds.seed` and `deliveries.body` (`strpos`): each
  review found a note on its way that the match could miss. Until the end, `withSignedFiles` carries
  the picture that the note of a waiting delivery names, and `legacyFileOf` in `postFeedback` the
  picture of a note of before sent again by its sender.
- **The limits of a person are read before the write, not reserved** (`admitFile`). The count of a
  minute is one `incr`, atomic, and counted after the size and the type passed: a refused file costs
  no count. The files and bytes in transit are read, then the file is written: two requests at the
  same moment can each pass, so an account can hold one file of 10 MB per request in flight over
  `MAX_HELD_BYTES`, and never more than the 20 of its minute.
- **A delivery that arrived is written first**, then the end of its files: a store of files that does
  not answer then costs the files their hour, never a second sending of the note.
- **An attempt of a delivery changes nothing of a file**: it reads and signs. A `2xx` brings the end
  of the files it carried to one hour; a failure leaves them, and the next attempt signs them again.

## The `github` connector of a workspace (FRU-359)

Decision of Mathieu of 2026-10-21 on FRU-188, option A: **one public GitHub App of the worker**,
« Fruitback App » (`fruitback-app`, App ID 5409420, of `sakuga-software`), with Issues read and write,
Metadata read, and no webhook. Each organisation of a client installs it. `github-connector.ts` is
the mechanism, `SECURITY.md` (« The GitHub App key ») says what the key reaches and how to replace it.

### The rules, in short

- **The connector keeps the id of an installation, and nothing more**, sealed by
  `FRUITBACK_SECRETS_KEY` (`sealInstallation`). No token is written anywhere: the key of the App is in
  `FRUITBACK_GITHUB_CONNECTOR_PRIVATE_KEY`, and the tokens are in the memory of the process.
- **A token reaches one repository.** The mint sends `repositories: [<name>]`, and the answer of
  GitHub must name the repository of the destination alone (`full_name`, without case): an
  installation of another owner with a repository of the same name gives no token that the worker
  uses.
- **The cache of the tokens is keyed by the installation and the repository** (`createGithubApp`),
  and it is one per process (`githubAppFor`): `createConnectorStores` builds a store per request.
  A token is used until five minutes before its end, as in the store `github`.
- **A refusal is « Needs attention »**: `403` or `422` on the mint, `403` or `404` on a call of the
  repository, is `key-lacks-access`; `404` on the mint (no such installation) is `connection-ended`.
  The token of a refused call is dropped. A `403` with `retry-after`, or with
  `x-ratelimit-remaining: 0`, is a rate limit and changes nothing. A `422` on an issue call is a
  refusal of the note, not of the connector.
- **The destination keeps the repository in `teamId`**, in lower case: `site_destinations.team_id`
  takes it with no migration, and `scope`, `destinationId` and `placedAt` carry it as they carry a
  team. The store reads it again strictly before each call (`readGithubRepository`), and a client
  with none is a `StoreError`: there is no repository by default.
- **The issues, the labels and the stages are the store `github`'s** (`createIssueStore`,
  `createTokenCache`, `readRsaPrivateKey` in `github.ts`). `FRUITBACK_STORE=github` keeps its own
  variables, its lookup of the installation by repository, and its tests.
- **`FRUITBACK_GITHUB_CONNECTOR` and its key go together.** One without the other, a value that is
  not `<app id>:<client id>:<client secret>`, a key that is not RSA, or no `FRUITBACK_SECRETS_KEY`:
  refused at boot, and no reason quotes a value. The PEM is read as `FRUITBACK_GITHUB_PRIVATE_KEY`
  is: its line breaks as they are, or written as `\n`.

### For FRU-360 and FRU-361

- The console API takes `{ "connector": "<id>", "repository": "owner/name" }` for a `github`
  connector, on `POST …/destination` and `POST …/destinations`, and refuses a `teamId` or a
  `projectId` beside it. It answers the destination with the repository in `teamId`, and the label
  `GitHub · owner/name`. Nothing asks GitHub when a destination is set.
- `POST …/connectors` refuses the kind `github` (`400 invalid-connector`). FRU-360 writes the
  connector, with `sealInstallation`, after it checks that the installation is of the person who
  connects: « The installation of the GitHub App on a workspace (FRU-360) » below.
- The routes `…/teams`, `…/states` and `…/settings` answer `404` for a `github` connector. The
  console shows its connector with no settings until a ticket adds them.

### What was not measured

- **No real repository and no real installation.** The routes, the bodies and the answers are the
  ones of the REST documentation, version 2022-11-28, played against a GitHub on a port of the
  machine (`github-connector.test.ts`). That the answer of `access_tokens` lists `repositories` with
  their `full_name` is the documentation's example: a first note on a real installation is the
  measurement this lacks.

## The installation of the GitHub App on a workspace (FRU-360)

`github-app-flow.ts` is the flow, `oauth-flow.ts` the parts it shares with Linear's (FRU-134), and
`SECURITY.md` (« The GitHub App, installed on a workspace ») says what it protects.

### The rules, in short

- **The App asks for the user authorization at its installation, or nothing is attached.** With
  « Request user authorization (OAuth) during installation » off, GitHub sends back no `code`: the
  worker cannot check who reaches the installation, writes no connector, answers `unauthorized-app`
  and names the setting in its log. A review of #461 asked for a word of its own: `failed`
  hid the cause. The three settings are in `apps/worker/cloud/README.md`.
- **The flow is Linear's.** `POST /console/workspaces/<id>/connectors/github/start`, for an owner or
  an admin, answers `201 { url }`: a ticket for `GET /auth/github-app/start`, good for a minute and
  spent once. That navigation sets the cookie `fruitback_github_app_state` on the path of the
  callback, then answers `302` to `https://github.com/apps/<slug>/installations/new?state=<state>`.
  The POST cannot answer the address of GitHub itself: a call of the console from its own origin
  cannot set a cookie of the worker that the way back carries.
- **The slug is GitHub's** (`GET /app` with the JWT of the App), asked once for the process. A start
  that cannot read it goes back with `failed`, and the next start asks again.
- **The way back is refused unless its `state` is the one of the cookie**, issued by this worker in
  the last ten minutes and not spent. Then the role (`manage-workspace`) and the suspension of the
  workspace are read again, the `code` is changed for a user token at
  `https://github.com/login/oauth/access_token` (client id, client secret, code, `redirect_uri`),
  and every page of `GET /user/installations` is read with that token, until `total_count`. **The
  `installation_id` is attached only if it is in that list.** No PKCE: `installations/new` takes no
  `code_challenge`.
- **The user token serves that check only.** No row, log or answer holds it, and its
  refresh token is not read. The client secret goes to the exchange only.
- **One installation feeds one workspace.** `connectors.installation` holds
  `installationFingerprint`, an HMAC-SHA256 of the id with `FRUITBACK_SECRETS_KEY`, under a unique
  constraint (migration `0024_github_installation`). `attachInstallation` inserts with
  `ON CONFLICT DO NOTHING`, so two callbacks at the same moment make one connector. An installation
  that another workspace holds answers `elsewhere`, and frees itself when that connector goes.
- **To install again on the same workspace keeps the connector**, its id and its destinations: the
  label and the sealed id are written again. GitHub sends `setup_action=update` for an organisation
  that has the App already, and the worker treats it as `install`. Another installation is a second
  connector beside the first, as two Linear connectors are.
- **The way back says one word** to `/w/<id>/connectors?github=`: `connected`, `requested` (an
  owner of the organisation must approve, and nothing is written), `elsewhere`, `refused` (the person
  does not reach the installation), `forbidden`, `suspended`, or `failed` (GitHub said nothing usable).
  A `state` that is not this browser's goes back to `/?github=unstarted` (FRU-361), with no workspace named.
- **`GET …/connectors` answers `githubApp: true`** where the worker has the App, a secrets key, a
  public address and a Kv, as it answers `linearOAuth`. The console offers the installation only then.
- **The routes of a Linear connector stay Linear's.** `…/teams`, `…/states` and `…/settings` answer
  `404` for a `github` connector, the answer of a connector that does not exist, and
  `POST …/connectors` refuses `kind: 'github'`: the installation is the only way to make one.

### The guards, each planted out

`github-app-flow.test.ts` plays GitHub on a port of the machine. It gives two installations a page,
so a second page exists. Each line was planted in the code, and the test named went red:

- No check against `/user/installations`: « refuses the installation of another client ».
- The first page only: « attaches an installation that the person reaches, found on the second page ».
- The `state` not compared with the cookie: « refuses a callback with no state, from another
  browser ».
- The role not read again: « asks the role again on the way back ».
- The user token in the label of the connector, or in the Kv: « keeps neither the user token nor its
  refresh token ».
- The fingerprint with the workspace in it: « refuses an installation that another workspace holds ».
- `…/teams` served for a `github` connector: « answers 404 for its teams, its states and its settings ».
- `attachInstallation` without the workspace in its update: the conformance case of the accounts.

### What was not measured

- **That GitHub sends the `state` back on the way back of an installation.** The documentation says
  that the `state` of the installation address « return[s] people back to that state after they
  install, authenticate, or accept updates » (« Sharing your GitHub App »), and it does not say how.
  Measured on 2026-10-21: `GET https://github.com/apps/fruitback-app/installations/new?state=…`
  with no session answers `302` to the sign-in, with the `state` in `return_to`. The first real
  installation is the measurement this lacks. If GitHub drops it, every way back is refused: the flow
  fails closed, and never falls back to the cookie alone, which would let a page post the code and
  the installation of an attacker into the browser of a victim.
- **The pages of `/user/installations`.** The worker reads `total_count`, not the `Link` header, and
  stops at 100 pages of 100. The fake gives two a page to prove the second page is read.
- **No real installation.** The routes and the fields are the ones of the REST documentation,
  version 2022-11-28, and of « Generating a user access token for a GitHub App ».

## The repositories of an installation, for a destination (FRU-361)

The console chooses the repository of a destination in a list. `GithubApp.repositories` in
`github-connector.ts` reads it, and `SECURITY.md` (« The GitHub App key ») says what its token reaches.

### The rules, in short

- **`GET /console/workspaces/<id>/connectors/<connector>/repositories`** answers
  `200 { repositories: [{ fullName, private }] }`, in the order of GitHub. It is for an owner or an
  admin (`manage-sites`), as `…/teams` is. A connector of another workspace, of another kind, or that
  does not exist answers the same `404 not-found`. A worker with no App answers
  `404 connectors-unavailable`.
- **The token of the list asks for `permissions: { metadata: 'read' }`, and for no repository.** It
  is the one token that reaches the whole installation, so it can read the names of the
  repositories and write nothing. A token that GitHub answers with another permission is refused.
  It never goes into the cache of the tokens: each list mints its own, and no issue call can get it.
- **Every page of `GET /installation/repositories` is read, until `total_count`**, with
  `MAX_LISTED_REPOSITORIES` (1,000, 10 pages of 100) as the hard cap. The answer gives `total`, the
  count GitHub gives (FRU-500): past the cap, the page of a site says the list is cut, and how much,
  and takes the name of another repository. `GET …/repositories?name=owner/name` reads that one alone,
  with the token `repository()` mints for it (that repository, the metadata), so a repository of
  another installation is not found. The popup's `GET /session/sites/places` keeps the list alone:
  the contract of the extension does not move.
- **The state of the connector follows FRU-359.** `404` on the mint is `connection-ended`, `403` or
  `422` is `key-lacks-access`. A list that GitHub answers ends `connection-ended` only: it says that
  the installation exists, and nothing of the repository of each destination.
- **A way back with no `state` of this browser goes to `/?github=unstarted`**, where FRU-360 sent
  it to `/`. That is also the way back of an installation from github.com, which never passed by
  `/auth/github-app/start`. Nothing is attached, and the console says to start from a workspace.

### The guards, each planted out

`github-connector.test.ts` plays GitHub on a port of the machine. Its tokens carry the permissions
that they asked for: a token with the metadata only gets `403` on an issue. Each line was planted
in the code, and the test named went red:

- The token asked with `issues: write` beside `metadata: read`: « lists every page, with a token
  that asks for the metadata only and for no repository ».
- The token of the list put into the cache of each repository that it lists: « never gives the
  token of the list to an issue: a note asks its own, for its repository ».
- No check of the permissions that GitHub answers: « refuses a token that GitHub gives with more
  than the metadata, and lists nothing with it ».
- `see-tracker` in place of `manage-sites`: « answers an owner or an admin, and refuses a member ».
- No check of the workspace of the connector: « answers 404 for a connector of another workspace,
  of another kind, or that does not exist ».
- Another cap in the code than in `SECURITY.md`: « quotes the most repositories that the list of an
  installation answers » in `security.test.ts`.

### What was not measured

- **No real installation.** The route and its fields (`total_count`, `repositories`, `full_name`,
  `private`) are the ones of the REST documentation, version 2022-11-28. That GitHub answers
  `permissions` in the answer of `access_tokens` is the documentation's example.

## The notes of before, rewritten once (FRU-378, FRU-449)

Mathieu's decision of 2026-10-25: the word « seed » goes, with no alias. A note is `fruitback.note`
at version 3, and no reader takes the payload of before.

### The rules, in short

- **No code of the worker reads the payload of before.** `rewrite-notes` rewrote it once, in the
  issues of Linear and GitHub, the rows of `notes` and the bodies of `deliveries`, and held the only
  reader of it. FRU-449 removed the command, its reader and `rewriteBlocks` of `NoteStore`, once
  Mathieu had run it in production. A worker of before 0.4.0 runs it on 0.4.0 first
  (`docs/self-hosting/upgrade.md`).
- **The read cache changed its prefix** (`read-v3` in `cache.ts`): an answer of before, with the
  issues of before, is never served to a widget of now. The widget keeps its drafts under a new key
  of `sessionStorage`, for the same reason.

## The logo of a workspace (FRU-428)

### The rules, in short

- **`/console/workspaces/<id>/logo`**: `POST` (the bytes, their type in `Content-Type`) and `DELETE`
  for `manage-workspace` (owner, admin); `GET` for every member. The route is `workspace-logo.ts`;
  `handleConsoleApi` sends it there after the guard of a suspended workspace.
- **PNG, JPEG, WebP; 512 KB; 4096 pixels a side; no SVG, no GIF.** `checkLogo` reads the signature and
  the size from the header of the image, and decodes nothing. No sanitizer of SVG is trusted here: an
  SVG is refused, not cleaned.
- **The bytes are in PostgreSQL**, in `workspace_logos` (one row a workspace, `ON DELETE CASCADE`),
  stored as the files in transit are (`bytea`), and not in their table: those end and are swept.
- **The contract**: each workspace of `/console/me`, of a creation and of a rename says
  `logo: "/console/workspaces/<id>/logo?v=<ms>"` or `logo: null`. The address is relative to the
  worker; `v` is the instant of the logo, so a new logo is a new address.
- **The read**: the checked type, `nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`,
  `Cross-Origin-Resource-Policy: same-site`, `Cache-Control: private, max-age=86400`. `SECURITY.md`
  says who reads it and why.

### The reasons

- **No SVG.** An SVG is a document, and an `<img>` is the only context where its scripts do not run;
  opened as a page it runs them, from the origin of the worker. A sanitizer on the worker needs a DOM
  (DOMPurify with jsdom) that the image does not carry, and an allowlist of our own is a parser of
  XML nobody reviewed. The logos people have are PNG and JPEG first.
- **The size from the header.** A PNG of a few KB can say 30000 × 30000 pixels, and every browser
  of every member would decode it. Reading the header is a few lines a format; resizing would need a
  decoder in the worker. The console draws the logo at a fixed size, whatever its pixels.
- **`same-site`, not `same-origin`.** The console and the worker are two origins of one site (the
  cookie of the console is `SameSite=Strict`): an `<img>` of the console is a request of another
  origin, which `same-origin` would block.

## The trigger of a site that starts an agent (FRU-468)

[agents.md](agents.md), « Starting an agent on a note », gives the framing; `SECURITY.md` what it
protects.

### The rules, in short

- **A row of `site_agent_triggers` per site, none by default**: the `rest` connector it calls, the
  moment (`verified-note` or `moved-to-todo`) and `enabled`. A site, its connector or its workspace
  that goes takes it. `GET` and `POST /console/workspaces/<id>/sites/<site>/agent-trigger`
  (`handleAgentTrigger` of `agent-triggers.ts`), for `manage-workspace`; `POST` and not `PUT`: the
  console API takes no `PUT` (`console-cors.ts`).
- **`requestAgent` is the one writer of a call.** It reads the trigger, and queues
  `agentRequestBody` on the connector's queue with `event: 'agent.requested'`. It never rejects: the
  note is kept whatever the trigger does.
- **`deliveries.event`** tells a call from a note's own delivery. `pendingOf` and `undelivered`
  read `note.created` only: a call names a note, but is not its place. The panel of the address
  lists both, each with its `event`.
- **Where it is called**: `postFeedback` and `postBatch`, after the index, for a note whose
  `authorOf` is not `visitor`; the status routes of the console (`console-notes.ts`) and of the
  extension (`reply-routes.ts`), when the stage becomes `todo` from another one. `set_note_status`
  of `/mcp` does not call it.
- **The body holds ids only**: `note.id` is `noteIdOf(site, note)`, the id that `get_note` takes.

## The agent keys of a workspace (FRU-461)

The identity of an agent with no browser, for the remote MCP server of FRU-463.
[agents.md](agents.md) gives the framing and the decisions; `SECURITY.md` says what a key protects.

### The rules, in short

- **`/console/workspaces/<id>/agent-keys`**: `GET` lists, `POST { name, sites, rights, days? }`
  makes, `DELETE /agent-keys/<id>` revokes, each for `manage-workspace` (owner, admin). The routes
  are `handleAgentKeys` of `agent-keys.ts`; `handleConsoleApi` sends them there after the guard of
  a suspended workspace.
- **The answer of `POST` is the one place the key is.** `secret`, then never again: the worker keeps
  its digest (`digest` of `session.ts`), in `agent_keys.key_hash`, unique. A revocation deletes the
  row. No answer holds the digest.
- **`resolveAgentKey` is the one reader of a key.** It refuses a key of another shape before it asks
  the database, then reads the key and its member in one statement (`agentKeyOf`, as `reach` reads
  a member: removed and suspended members join nothing). An expired key, a gone member and a key with
  no site left give the same `undefined`.
- **A grant is what the key and its member both allow, now**: the sites the key names that the member
  reads, and `write` when the key has it and the member has `manage-sites`. A reply needs less than
  a status, but a key holds one right for both, so the larger one decides. FRU-463 and FRU-464 read
  the grant at each call of `/mcp`, and keep nothing of it.
- **The sites of a key are rows of `agent_key_sites`**, `ON DELETE CASCADE` from the site, as
  `site_shares`: a site that goes leaves its keys. A key whose creator's account goes, goes too.
- **`createAgentKey` holds the row of the workspace** before it counts its keys: two keys made at
  once count each other, and the workspace never holds more than `MAX_AGENT_KEYS`.
- **`verifiedOnly` is a field of the key, `true` unless the request says `false`.** It is read
  with the grant, and FRU-463 applies it on a site that everyone reads. A tool argument would let
  the agent turn it off; decision 7 gives that choice to the team.
- **A key ends.** `DEFAULT_KEY_DAYS` (90) unless the request says `days`, 1 to `MAX_KEY_DAYS` (365).
  `days: null` is refused, not read as the default: decision 4 says no key lives with no end.
- **The last use of a key** (FRU-462): `handleMcp` calls `used` once the grant, the method, the version of the protocol
  and the body pass, and
  `markAgentKeyUsed` writes `last_used_at` in one `UPDATE` whose `WHERE` holds only when the use kept
  is `AGENT_KEY_USE_STEP_MS` (a minute) old or more: an agent that calls ten times a second writes
  once a minute, and most requests change no row. A failure to write it is logged and refuses
  nothing. The list answers `lastUsedAt`, or `null` for a key nobody used.

### The reasons

- **The member read again, not copied into the key.** A key copies nothing of its member's role at
  its creation: the rights of the member at each request are the ceiling, so a person removed from a
  workspace takes their keys' reach with them at once, with no hook to call.
- **The ceiling of `write` is `manage-sites`.** The keys are made by the owner and the admins
  (decision 1), who have it. A creator later made a member keeps a key that reads, and loses the
  write, rather than a key that sets statuses its member can no longer set.
- **A prefix.** `fbk_` lets a scanner of secrets (GitHub's push protection, `gitleaks`) be told what
  a Fruitback key looks like. The rest is 32 bytes of `crypto.getRandomValues`, as a refresh token.

## The remote MCP server, `/mcp` (FRU-463)

An agent with an agent key (FRU-461) reads the notes of its sites. [agents.md](agents.md) gives the
framing; `SECURITY.md` says what is protected.

### The rules, in short

- **`mcp.ts` is the transport, `agent-tools.ts` the tools.** `handleRequest` sends `/mcp` there after
  the rate limit, with the store of the request (`storeOfRequest`) and `routeFor`.
- **The transport is written here, with no SDK.** `POST`, one JSON-RPC message, one `application/json`
  answer: `initialize`, `ping`, `tools/list`, `tools/call`, and `202` for a notification. No stream
  (`GET` is `405`), no session id, no batch. Claude Code lists, reads and renders notes over it
  (measured on 2026-10-28 with `claude -p --mcp-config`, a key of `POST /__dev/agent-key`).
- **The key is read at each request** (`resolveAgentKey`), then the suspension of its workspace.
  Each refusal is `404`.
- **A note comes from the index, its content from its page.** `list_notes` reads one page of the
  index (`list`, with `since` since this ticket), then each page of the notes through `readPage`, the
  read of `GET /feedback` with its cache, which refreshes the index as a read of the widget does.
  `get_note` finds the page of a note with `pageOfNote`. So every store answers what its
  `findForPage` answers: the store conformance suite holds that read, and `mcp.test.ts` holds the
  tools on the store of a world.
- **The id of a note is `noteIdOf` of the console**: its site and its note id, opaque. The id of the
  issue in its tracker is `issueId`, for a key that sees the tracker.
- **`verifiedOnly` and `status` filter after the page of the index**, so an answer can hold fewer
  notes than its `limit`, and `next` still says that more wait. `status` is the key that each note
  gives in `status` (`own:<key>` for a status the worker keeps).
- **`notes_as_text` writes the text of `feedbackText`**, in English, with no placement: the worker
  has no page to find a note on. A whole site is its newest `MAX_TEXT_NOTES` notes, one block a
  page, and `truncated: true` past them.

## The write tools of `/mcp` (FRU-464)

### The rules, in short

- **`reply_to_note` and `set_note_status` are given to a key whose grant says `write`**:
  the key has the right, and its member has `manage-sites` now. Any other key does not list them, and
  `tools/call` answers `-32602`, as for a tool that does not exist.
- **A reply goes through `store.reply` with the author `{ kind: 'agent', name }`**, the name of the
  key. `replyText` writes `**<name>** via Fruitback · agent` (the same word in each language), and
  `readPage` gives every comment whose first line is exactly that `by: 'agent'` (`markedAgent`). The
  first line only, anchored: what a person typed is quoted under the line of the worker.
- **A status follows `postStatus`**: a key of the site's own statuses (`own:<key>`), a hidden one
  refused, a note in a tracker answers `statuses-not-taken`, then the index is refreshed.
- **The limit is per key**, `AGENT_WRITE_LIMIT` a minute, in its own counter of the `Kv`
  (`fruitback:rate:agent:`), counted once the write is one the store would take.
- **Each write that the store took goes in `agent_writes`** (migration `0035`): the key by its id
  and its name, with no foreign key, so a revoked key keeps its log. A log that fails is said in the
  log of the worker and never answered to the agent: the write is in the store, and an error would
  have the agent write it a second time. `GET
  /console/workspaces/<id>/agent-keys/<key>/writes` answers it to `manage-workspace`.
- **The store of the tools is `watchedStore`**, as for the routes of the page: a call through a
  connector is noted on that connector.

## The version of the worker, and the last release (FRU-520)

### The rules, in short

- **The worker says its version**: `version` of `GET /console/admin/instance`, the `version` of
  `apps/worker/package.json`, imported in `release.ts`. The versions of the packages move together
  (`fixed` of `.changeset/config.json`), and the tag `vX.Y.Z` of a release names them: the image of
  a release says the number of its tag.
- **The last release comes from GitHub**, as for the extension (FRU-519):
  `releases/latest`, which leaves the drafts and the pre-releases out. `update` of the same answer is
  that release when it is newer than the worker, else `null`. A page that is not under
  `github.com/sakuga-software/fruitback/releases/` is never given.
- **One check per process, built in `server.ts`**, and handed to the requests as `latestRelease` of
  the context. A suite builds none, so no test asks GitHub. It keeps the answer in memory a day, and
  a failure an hour. Two visits at the same time share one request.
- **Only the first question of a process holds the screen, 3 s at the most**, in parallel with the
  counts. A later question runs behind the visit, which gets what was known: a server with no way
  out loses 3 s once per start, not once per hour (review of #816). A failure, a timeout or an
  answer it cannot read gives `update: null` and a `200`: the line is never worth a problem.
- **Only an administrator's read asks.** The guard of `ADMIN_ROUTES` runs first: any other account
  gets `404`, and GitHub is not asked.
- **`GET /console/admin/release` answers `version` and `update` alone**, for the banner of the
  console. It is a read of `ADMIN_ROUTES` behind the same guard. It names no workspace, so it writes
  no trace. Not in `/console/me`: each page of each member reads that one, and the first question of
  a process holds 3 s. Not `/console/admin/instance`: its read traces the workspaces of the connectors
  that need attention, at each page.
- **`FRUITBACK_NO_UPDATE_CHECK=1` stops it**, for an instance with no way out or one that does not
  want GitHub to see its address.
- **The console of the Cloud shows no release** (`releaseToShow` of `instance.ts`): its release
  updates it. A worker of before says no `version`, and the console draws no « Version ».

### The reasons

- The ticket asks for a button that updates the instance, as Dokploy does. **There is no button**
  (Mathieu, 2026-11-05): a guide by tag and a banner that the administrator dismisses. Dokploy
  updates itself because its container holds `/var/run/docker.sock`, which is the root of the host.
  The worker and the console do not hold it: the console runs `read_only` with no capability. And a
  pull changes nothing for an instance that names a version or a digest, which is the choice to
  update by hand: a button there would have to write its `.env`.
- The commands that the screen gives are the two of `upgrade.md` for a moving tag (`edge`). The screen
  says to back up first, and links the guide for a pinned tag and for a rollback.

## The person who left a note is told when it is done (FRU-604)

### The rules, in short

- **One row of `done_notices` for each note that waits, and one message, then the row goes.** A
  member's row names the account (`watch` when the note is planted), a visitor's row the address
  they gave. `take` claims the rows of the notes done for `DONE_CLAIM_MS` (10 minutes) and answers
  them in one statement, so two reads of one page send one message
  (test:`answers a row to one of two takes at once`). The row goes only after the provider took the
  message (`sent`). A failure (the provider refuses, or the account cannot be read) keeps the claim
  for `DONE_RETRY_MS` (5 minutes, FRU-619), so the reads of the page in between do not fail and log
  again every 15 seconds
  (test:`waits 5 minutes after an account that could not be read, then sends (FRU-619)`). A row
  whose page the read does not hold is released at once. A process that stops while it sends leaves
  a claim that runs out
  (test:`keeps a row that a read took and did not send, and gives it again once its claim ran out`).
  Kentō's review of #839 found the first version, which deleted the row before the send: a stop
  between the two lost the only message. The order chosen sends twice in one case (the database
  refuses the removal after the provider took the message), which is the lesser harm.
- **When: when the worker learns that the note is done.** `readPage` calls `sendDoneNotices` after
  `refresh`, inside the read cache: a read that asked the store. The two routes of a status
  (`POST /feedback/<id>/status`, `POST /console/…/notes/<note>/status`) call it on a move to done.
  Not awaited: the mail provider never holds a read, and `sendDoneNotices` never throws. A note
  moved in a tracker that nobody reads again sends nothing, as its index row stays old.
- **Only on a site that offers it** (Mathieu, 2026-11-06): `sites.notify_done`, off by default, in
  migration `0042`, and of no effect where only members write (`offersDoneNotice`, carried to the
  routes as `notifyDone` of the client). Off: no token, no row for a member either, `404` on the
  route as with no mailer, nothing sent. Turned off, `addSite` deletes the rows of the site. The
  member's e-mail is behind the same switch: the decision is about the visitor, and a member's
  e-mail is never on by default either.
- **A visitor gives an address only for the note they just sent**: `POST /feedback` answers
  `notify: { token }` (HMAC of the site, the note and an expiry, under a key derived from
  `FRUITBACK_AUTH_SECRET`), and `POST /feedback/<note>/notify` takes `{ email, token }`
  (`notify-route.ts`). Stateless: a visitor who gives nothing costs no row.
- **No token for a member** (told at the account's address), **for a reporter the site signs**
  (nobody the worker can write to), nor **for a page of another origin than the site**: the link of
  the message opens that page.
- **No word of the note in the message**, and the host is written with `unlinked`: the text is the
  sender's, and the message leaves under the name of Fruitback.
- **Nothing without a mailer.** No row, no token, `404` on the route. The worker of development has
  no provider: `dev-worker.fixture.ts` gives `provideDevDoneMailer` a mailer that keeps the messages
  for `GET /__dev/mail`, and only these messages use it (`doneMailerFor`), so the sign-in by link
  stays off in development. `POST /__dev/stage` also moves a note of the Linear in memory.
- **The rows go after `DONE_NOTICE_KEEP_MS` (90 days)**: `sweepDoneNotices` each hour
  (`DONE_SWEEP_MS`), and `take` skips a row whose time ran out. They also go with the row of the
  index (`done_notices_site_id_note_id_fkey`, `cascade`) and with the account.
- **Migration `0042_done_notices` only adds a table**: no row moves.

### The reasons

- The ticket asked for « une seule fois par navigateur »: the widget asks once in a browser on a
  site, and the address serves one note. A second note of the same visitor is not followed: keeping
  the address in the browser, to give it again, would put it in the `localStorage` of the client's
  page, which any script of the page reads. The safer reading was chosen.
- The token is the whole of the protection of the route: without it, anybody could put an address
  on the note of somebody else and have Fruitback write to it. The two limits (3 a minute from a
  caller, 10 a minute for a site) bound what an owner of a site can still do with their own notes,
  which SECURITY.md says.

## The connectors of a plugin (FRU-621)

Mathieu asked for more connectors on 2026-11-08: Jira Cloud, GitLab, Slack, ClickUp, Asana. Two
agents write them at once, so each one lives in files of its own, and no list is edited by two.

### The rules, in short

- **A connector of a plugin is one file of `apps/worker/src/trackers/`**, `<kind>.ts`, which exports
  a `TrackerPlugin` (`trackers/plugin.ts`) or `undefined`. The five kinds are listed once, in
  `trackers/kinds.ts`, before their plugins exist: a row of a server of after is read, and its
  connector is a store that is down.
- **The console draws it from `apps/console/app/trackers/<kind>.ts`** (its card, its mark, the fields
  of its form) and its French from `<kind>.fr.ts`, which `messages.fr.ts` merges at its end. Every
  sentence that all plugins say is in `parts/connector-plugin.tsx`, with the service as `{source}`.
- **The routes, the store of a site, the health and the OAuth flow read the plugin through
  `pluginOf`**: `POST /connectors` with its kind, `POST /connectors/<kind>/oauth`,
  `GET /connectors/<id>/places`, `/auth/<kind>/start` and `/callback`. A destination keeps the place
  as its `teamId`, as `readPlace` reads it, and its label is `<name> · <place>` as `placeName` says.
- **A plugin says a refusal with the errors of `plugin.ts`**: `TrackerKeyRefused`,
  `TrackerKeyForbidden`, `TrackerConnectionEnded`. `troubleOf` reads them, so the console says
  « Needs attention » with what to do. Any other `StoreError` is a service that is down.
- **A plugin reaches its service through `access.http`**, never `fetch` itself: a test hands over a
  `fetch` to its own fake service (`trackerHttp`), and the contract tests replay the answers of the
  official documentation there. `trackers/fake-plugin.fixture.ts` is the example.
- **Its application of OAuth is `FRUITBACK_<KIND>_OAUTH`**, named in its `envNames`: `env.ts` reads it,
  refuses a value that is not two parts, and `compose.test.ts` holds the compose file and the
  reference of the variables to it.
- The popup of the extension does not choose a place of a plugin yet (`offerOf` answers none): the
  Sites screen does.

## A worker that keeps no task (FRU-651)

### The rules, in short

- **`FRUITBACK_TASKS` is `on` by default, or `off`.** Another value is refused at boot. `on` is the
  default because a worker of before keeps the notes of a site with no destination: `off` by
  default would refuse them after an upgrade.
- **With `off`, a site with no destination gets the own store read-only** (`readOnly` in
  `connectors.ts`): its notes of before stay readable, and a new note, a status, an edit, a reply or
  a withdrawal is refused. A new note answers `502 no-destination`, so the widget keeps it.
- **A connector that only receives still gets the own store whole**, but no status. An address,
  Slack or a routine keeps its notes there: they are a delivery, not a task. A status is a task:
  `statusesFor` answers `false` and `setStatus` refuses, for every client, so the routes of the
  extension and of MCP refuse it as the console does.
- **The console reads it twice**: `/console/me` says `tasks`, and the list of the notes answers
  `canSetStatus: false`, which hides the select and the drag. The status route answers
  `403 tasks-off`. `/health` says `"tasks": "off"`, and nothing when it is `on`.

### The reasons

Mathieu, 2026-11-22: tasks in Fruitback are a module that a self-hosted worker can turn off, for a
team that keeps its tasks in its own tracker. The setup of the console does not ask for a
destination yet when it is off: a note is then refused, and the widget keeps it.

## The fields of a task (FRU-652)

### The rules, in short

- **A task the worker keeps has an assignee, a priority, a day and labels**, in `notes`
  (`assignee_account_id`, `priority`, `due_on`) and in `labels` and `note_labels`. They belong to
  the worker, not to the note contract: the widget neither writes nor reads them, and
  `NOTE_VERSION` does not move. `task-fields.ts` reads a change and a label.
- **The rights are the rights of the status**: the author of the note, or a role that manages the
  sites. The assignee must be a member of the workspace, and each label a label of it (`409`
  otherwise). A guest changes only a task of a site shared with them.
- **A label is a name unique in its workspace and a colour `#rrggbb`.** Whoever reads the notes
  reads the labels; a role that manages the sites writes them. A label removed leaves every task.
- **The routes are `POST …/notes/<note>/task`, `GET` and `POST …/labels`, and `POST` and `DELETE
  …/labels/<id>`** (`console-tasks.ts`). The console API takes no `PATCH`: a change is a `POST`.
  Every write answers `403 tasks-off` on a worker that keeps no task.
- **The list of the notes gives each kept note its `task`**, read with the status in one statement
  per page, and its labels in a second one.

## The place, the archive and the deletion of a task (FRU-665)

### The rules, in short

- **A task keeps its place in its column** (`notes.position`, a `double precision`, smaller first).
  A task with none sits by its date, the newest first: the console reads `-createdAt` for it, so a
  place written between two tasks is the middle of theirs, and no row of before is rewritten.
- **An archived task has `archived_at`**, in `notes` and in `note_index`: the list reads the index,
  leaves the archived ones out, and `?archived=1` reads them alone. A page still shows its pin.
- **`DELETE …/notes/<note>/task` deletes the task**, its replies and its labels (`cascade`), and its
  row of the index, with the rights of the status. The read of its page is invalidated.
- `position` and `archived` are fields of `POST …/task`, refused at `403 tasks-off` like the others.

## The filters on the fields of a task (FRU-655)

### The rules, in short

- **The index keeps the fields of a task** (`task_assignee_id`, `task_priority`, `task_due_on`,
  `task_label_ids`): the list reads the index, and a filter on a field of `notes` would read a second
  table at each page. `setTaskFields` writes them in the transaction that writes `notes`;
  `removeLabel` takes the label out of every row; the assignee goes when the account goes (`set null`).
  `0049_task_filters` fills them for the tasks kept before.
- **The filters of `GET …/notes`**: `assignee` (an account, `me` or `none`), `priority` (one of them or
  `none`), `label`, and `due` (`overdue`, `week` or `none`). `overdue` and `week` need `today`, the
  day of the person as `YYYY-MM-DD`: the worker does not know the zone. Each filter holds with the
  others, and the counts read the same filter.
- **Not here yet**: the sorts by priority or by day, and the groups by assignee, priority or label. A
  page of the list is read by date with a cursor; another order needs its own cursor.

## One note, read whole for the console (FRU-653)

### The rules, in short

- **`GET …/notes/<note>` reads the note through `readPage`**, as `get_note` of MCP does: the page of
  the note from the index, then the read of that page, with its cache. `app.ts` gives the console
  this read (`readNote` of `ConsoleSeams`), with the store of the request.
- **The site is routed with no `Origin`**: the request comes from the console, which is no origin of
  the site, and the route of the console checks the reach of the caller before it reads.

## Several tasks at once (FRU-656)

### The rules, in short

- **`POST …/tasks`, `{ notes, change }`, changes several tasks in one call**, and
  `POST …/tasks/delete`, `{ notes }`, deletes them (`console-tasks.ts`). `notes` are the ids of the
  list, 1 to 100 (`MAX_TASKS`). `change` takes the fields of `POST …/notes/<note>/task` but the
  labels and the place, `status` as `POST …/notes/<note>/status` takes it (`own:<key>`), and
  `addLabels` and `removeLabels`, which keep the other labels of each task.
- **One transaction, the rights of one task for each** (`changeTasks`, `deleteTasks`): the store holds
  the sites of the tasks in one order, then checks and writes each task with the code of the routes of
  one task (`keptTaskOf`, `writeTaskFields`, `writeStatus`, `dropTask`). One refusal throws, nothing
  is written, and the answer names the task in `note`, with the error of the route of one task;
  `too-many-labels` is a task that would hold more than 20 labels.
- **A status is a key that the site of every task has**: a status the team added to one site only is
  `409 status-changed` for a task of another. A task moved to Done tells whoever left it, and a task
  moved to To do may start the agent of its site, for each task, as the route of one does
  (`afterStatusMoved`, `console-status.ts`).

### The reasons

- Before, the console had no gesture for several tasks. Changing 25 of them was 25 calls, each
  followed by a read of the list; a refusal in the middle left some changed and some not.

## The events of a task, sent to an address (FRU-660)

### The rules, in short

- **Three events of the queue of the deliveries**: `note.status_changed` (the status before and
  after as `own:<key>`, and the stage of each), `note.replied` (the id of the reply) and
  `note.updated` (the names of the fields that changed, in the order of `TASK_EVENT_FIELDS`:
  `assignee`, `priority`, `labels`, `dueOn`). Ids and names only, as `note.edited` (FRU-605): never
  the text of a reply nor the value of a field. `note-events.ts` writes the bodies.
- **The store queues them, in the transaction that writes the change** (`queueTaskEvents` of
  `note-events-postgres.ts`): `writeStatus` and `writeTaskFields` of the accounts, which write one
  task and each task of `changeTasks` (FRU-656), `removeSiteStatus`, and `setStatus` and `reply` of
  the notes. So the console, `/mcp`, the extension and a change of many tasks (one event for each
  task) emit, and no event is sent for a change that rolled back. A path that writes a status, a
  field or a reply some other way must call it too.
- **A queue that refuses the event never fails the change**: the event is queued in a savepoint of
  the transaction, and its failure is logged. The change is kept first, as for `note.created` and
  `note.edited`: losing what a person just wrote is the one failure the product cannot afford. The
  cost is an event that is not sent, which the log says. Chosen on 2026-11-24 for the review of #912,
  in place of a first version that failed the change.
- **No order between the requests**: the queue sends a pass together and tries a failed one later.
  `at` orders the changes of a task; the two events of one change of many tasks share it.
- **Only a note sent to an address**: the row of the index that names it `FB-<row>`, and the same
  note, whose connector is a `rest` connector of its workspace. A note with no destination, of a
  tracker, of Slack, or of a connector removed since gets none.
- **A change that changes nothing emits nothing**: the status compared as `own:<key>`, the fields
  compared one by one, the labels as a set (`changedTaskFields`). The place in a column and the
  archive are no field of the event: they emit nothing.
- **A removed status that moves its tasks emits one event for each task.** A status that changes
  stage changes no status of a task, and emits nothing. A withdrawal emits `note.withdrawn` only.
- **An address takes a reply**, kept in the worker's own store (`createConnectorStores` gives the
  reply of the own store back), unless its workspace hides the replies of the connector. It still
  takes no verdict (FRU-294).

### The reasons

FRU-649 asked for an event for a status, a reply and a field. The store, and not a route, queues
them, because four paths write a status (the console, the extension, `/mcp`, the removal of a
status) and more come (the change of many tasks, `/mcp` for the fields): a route that forgot would
be a change the address never hears of. In the transaction, because an event queued after the
commit is lost when the process stops between the two, and one queued before is sent for a change
that rolled back.

Before FRU-660 an address took no reply, because nobody of the team would read it: the address
received the note once, and nothing after. It now receives `note.replied`, and the thread of the
pin is read from the worker, so the reason is gone. Proposed on 2026-11-24 in FRU-660, in place of
the rule of FRU-257 for an address; it waits for the explicit agreement of Mathieu.

## The tools of a task in `/mcp` (FRU-659)

### The rules, in short

- **`list_notes` and `get_note` give the fields of a task in `task`**, as the list of the console
  does: `list_notes` from the rows of the index it reads (`kept.task`), `get_note` from `taskOf` of
  the index, the same read (`keptOf`) for one note. The place in its column is left out: only the
  board reads it. A note in a tracker has no `task`.
- **`list_notes` takes the filters of the console** (FRU-655) through `queryOf`: `assignee` (an id or
  `none`), `priority` (one or `none`), `label`, `due` with `today`, and `archived`. A key is no
  account, so `assignee: 'me'` is refused. With no `today`, the day of UTC: an agent has no browser.
- **`task_choices` gives the ids**: the labels of the workspace (`labels`), and its members who are
  not guests (`membersOf`, `MAX_TASK_MEMBERS`, as the menu of the console reads them), an id and a
  name, or the address of a member with no name, as the menu shows it. A grant whose role does not `read-members` gets no member.
- **`update_task` writes as the console and `set_note_status` do.** It reads every field with
  `readTaskChange`, and the status with the reads of `set_note_status`, before any write. The fields
  go through `setTaskFields`, with the member of the key (`grant.account`) and `manages: true`: a key that writes has a member with
  `manage-sites` (FRU-461). Its transaction refuses a member or a label of elsewhere, and writes
  nothing then. The status goes through `store.setStatus` and the index after; a status that fails
  then answers « The fields were saved; the status was not. », so that the agent sends the status
  again and not the fields. Each part is one row of
  `agent_writes` (`task`, `status`), and one charge of the limit for the call.
- **The tools of a task follow the module** (FRU-651): with `FRUITBACK_TASKS=off`, `task_choices`,
  `set_note_status` and `update_task` are not listed and `tools/call` refuses them. `set_note_status`
  could only answer `statuses-not-taken` there. `TOOLS_VERSION` is `3` since `create_task`, and `4`
  since FRU-708.
- **`create_task` writes a task by hand (FRU-657) as the console does**: `readNewTask`, then
  `createTask` of the accounts, with the member of the key as its author. Before them, an argument it
  does not take is refused, not dropped: an agent that sends `due` for `dueOn` would read a task with
  no day as written. The transaction refuses a status, a member or a label of elsewhere, and writes
  nothing then, so there is no partial write: no error is answered once the task is written, and a
  `StoreError` of the write says that the task may have been written. One charge of the limit, one row
  of `agent_writes` (`create`, with its status). It calls no trigger: an agent cannot start itself
  (FRU-468), where « New task » in To do does.
- **`update_task` and `set_note_status` take a task written by hand**: its page is `NO_PAGE`, so no
  store of the notes holds it; `setTaskFields` then `setNoteStatus` of the accounts write it, with
  the member of the key and `manages: true`, in the order and with the answers of a note.
  `list_notes` lists them since FRU-708 (below).

## The tasks written by hand in `list_notes` (FRU-708)

### The rules, in short

- **`list_notes` lists the tasks written by hand with the notes of the pages**, in the order of the
  index, newest first. The index already holds them (`page_url` is `NO_PAGE`), so its filters (the
  stage, `since`, `q`, and the filters of a task of FRU-655) take them as they take a note, and
  `limit` and `next` count them. Before FRU-708 the read of the pages left them out, and an agent
  that went through its tasks with `list_notes` never saw the ones a person wrote: a page of the
  index that held 50 tasks answered no entry, and a `next`.
- **Each entry says its kind**: `kind: 'note'` for a note of a page, `kind: 'task'` for a task
  written by hand. A task is the object `get_note` gives as `{ task }`: what was written in `task`
  (`fruitback.task`), and its fields in `fields`. A note keeps its shape, with its fields in `task`.
  The shape of `get_note` stays as it was, with `kind` added, so a reader reads the same object in
  both tools.
- **Considered: one shape for both**, a task with its fields in `task` and what was written in
  `note`. Refused: `note` is a note of a page for every reader (a pin, a page, an element), and a
  task has none of them. `kind` costs one field, and keeps the shape of `get_note`.
- **The tasks of a page of the index are read at once**, by `readTasks` of the accounts: three
  statements whatever their number (the rows of the index, the rows of the notes, and the newest
  replies of each, through `repliesOf` of the store of the notes). `readTask` is `readTasks` of one
  task, so `get_note` reads the same object. Measured on PGlite, a page of 50 tasks: 13 statements
  and 8 to 27 ms for the call; one `readTask` for each task made 160 statements and 33 to 104 ms.
  `notes_as_text` of a whole site reads its tasks the same way.
- **`verifiedOnly` reads a task as a note**: by the `verified` of its `reporter`. The worker writes
  it from the session, so every task it wrote passes; a row whose author is no longer the worker's
  word does not, in `list_notes`, `get_note` and `notes_as_text`.
- **`status` filters a task by its `status`**, `own:<key>`, after the page of the index, as for a
  note.
- **`TOOLS_VERSION` is `4`**: `list_notes` answers what it did not answer before.

## A task written by hand (FRU-657)

### The rules, in short

- **`POST …/notes` writes a task**: `{ site, title, text?, status?, assignee?, priority?, dueOn?,
  labels? }`, `201 { id, identifier, stage }`. `createTask` of the store of the accounts writes it in
  one transaction: the row of `notes`, its status, its fields, its labels and its row of the index.
  `readNewTask` of `task-fields.ts` reads the body; `/mcp` takes the same two (FRU-659).
- **The site was required here.** A task with no site came with FRU-672 (below).
- **The task is kept by the worker, whatever the destination of its site**: place `fruitback`,
  reference `FB-<n>`. It never goes to a connector, so no `note.*` event of a REST address carries
  it. The routes of a task kept by the worker (status, fields, archive, deletion) take it as they
  take a note, with the rights of the status: its author is the account of the session.
- **It has no page: `page_url` is `NO_PAGE`, the empty string**, in `notes` and in the index. No
  canonical address is empty, so no read of a page asks for it, and no migration was needed.
  **Every reader that goes from the index to a page checks it first**: a read of no page would ask a
  tracker for every issue of its team. `readNote` of `app.ts`, `get_note`, `reply_to_note`,
  `set_note_status` and the page reads of `list_notes` and `notes_as_text` do. The list of the
  extension asks the index for the notes of a page only (`onPages`).
- **`readTask` reads it**, from its row, by the index: `{ task }` on `GET …/notes/<note>` and on
  `get_note`, where a note of a page is `{ note }`.
- **A task put in To do at its creation starts the agent of its site** (`moved-to-todo`), as a move
  of a person there does.

## A task with no site (FRU-672)

### The rules, in short

- **A task written by hand may have no site: it belongs to its workspace.** `POST …/notes` with no
  `site` (absent or `null`) writes it; `create_task` of `/mcp` still needs a site, since a key reads
  the sites of its grant only.
- **Its site is `NO_SITE`, the empty string**, in `notes` (`client_id`) and in the index (`site_id`),
  as its page is `NO_PAGE`. No site has an empty id, so no route of a site, no share with a guest and
  no grant of a key names it, and the id of the task (`noteIdOf('', note)`) goes through every route
  of a task as it is. The primary key of the index stays `(site_id, note_id)`, and so do the keys of
  `done_notices` and `note_versions` that point at it.
- **Migration `0062_tasks_with_no_site`** (0063 in the plan of the wave, renumbered as the others
  merge): the foreign key of the index to `sites` moves from `site_id` to `site_ref`, a column that
  PostgreSQL computes as `NULLIF(site_id, '')`, with its index for the removal of a site. A row of a
  site still goes with its site; a row with no site goes with its workspace
  (`note_index_workspace_id_fkey`). `dropWorkspace` deletes its rows of `notes`, which have no key.
  No row of before changes. Considered: `site_id` NULL. Refused: it is in the primary key and in two
  foreign keys of other tables, and every comparison of a cursor (`(created_at, site_id, note_id) <`)
  would need a `COALESCE`.
- **Its statuses are the built-in ones only** (the decision asked in the ticket): no row of `statuses`
  has the site `''`, so `ownStatusOf` takes `own:new` to `own:closed` and refuses any other
  (`status-changed`), and the list gives them for the site `''`. Statuses of the workspace would be a
  screen and a table of their own, for no need seen yet.
- **A member reads and writes it, a guest never** (the decision of the orchestrator): a guest reaches
  the sites shared with them, which never hold `''`, so every route of a task answers `404` to her, as
  for a site she does not reach, and the list, the counts of the bar and the search leave it out. The
  rights of a change are those of a task of a site: its author, or a role that manages the sites.
- **What a site gives, it does not have**: no trigger of an agent, no event to an address, no notice
  when it is done, no destination. The list joins `sites` by `site_ref` and keeps it with no address;
  the list of the notes of the instance too.
- **It stays when a site goes**, and goes with its workspace.

## The views of a person (FRU-723)

### The rules, in short

- **`GET`, `POST …/views`, `POST`, `DELETE …/views/<view>`** (`console-saved-views.ts`): the views a
  person keeps in a workspace, oldest first, `{ id, name, filters, createdAt }`. A view of another
  person, or of another workspace, is `404`, as a view that does not exist. Every role that reads the
  notes (`read-feedback`) keeps views.
- **`filters` are the names and values of the address of the Notes screen** (`VIEW_FILTERS`, the
  `FILTERS` of the console), and are checked by `queryOf` of `console-notes.ts`, the reader of the
  list itself: a value the list refuses is `400 invalid-filters` with its field. `created=week` is
  checked as `since`, and `due` with a day, as the console sends them. A view has a filter at least:
  with none it is « Notes ».
- **A person keeps only filters they can read**: `place` and `undelivered` need `see-tracker`, and a
  guest names only a site shared with them, or `403`. The views are checked again at each read: a
  view that the role of its person no longer reads is not answered, and is kept.
- **The table `saved_views` is beside the membership** (`member_id`, `ON DELETE CASCADE`), as
  `last_seen`: a person who leaves loses their views, and the workspace takes them with it.
- **20 views a person in a workspace** (`MAX_SAVED_VIEWS`), counted under a lock of the row of the
  membership (`FOR UPDATE`): two saves at the same moment count each other. A name is trimmed, 60
  characters at most, on one line.

### The reasons

- **In the database, not in `localStorage`**: the ticket asks that a view follows its person from one
  browser to another. The console reads them once with the frame of a workspace, as the counts of the
  bar.
- **Beside the membership and not the account**: a view names sites, labels and people of one
  workspace, and means nothing in another one. A person who comes back to a workspace is another
  member, with what they read then.
- **Checked by the reader of the list**: a second list of rules would drift from the list, and a view
  would then name a filter the list refuses. The check at each read costs no statement: the role and
  the sites are read once (`reach`).
- **The lock**: without it, 24 saves at once kept more than 20 views on a real PostgreSQL, three runs
  out of three; with it, 20 (test:`counts two views saved at once against the limit` on PGlite, and the
  case of the conformance suite on a server).

### What it costs

Measured in the process, `handleSavedViews` called with the store of the accounts on PostgreSQL 17 in
a container, the statements counted in the log of the server: 50 workspaces of 200 members, every
member with 20 views (10 000 members, 200 000 views). 60 calls after 10, three runs: `GET …/views`
1.9 to 2.3 ms median, 2.6 to 3.3 ms p95, 2 statements (`reach`, then the views). The plan finds the
member by `member_userId_idx` and the views by `saved_views_by_member` (0.04 ms of execution).

## The settings of a destination (FRU-739, a framing)

Mathieu asked on 2026-11-27 to set, destination by destination, what a note becomes when it arrives:
the status it arrives in, the title and the description, the assignee, the capture joined by default,
and the technical details that go with it. Labels, a priority, a project or a milestone by default
may follow. This section is the framing, written before any code. The orchestrator decided where the
settings live and what a template may touch on 2026-11-28. The board is
[`design/destination-settings/`](../../design/destination-settings/destination-settings.html), and the
tickets are at the end.

### The rules, in short

- **The block of the note never changes.** A description of a tracker ends with the JSON block of the
  whole note (`buildNoteBlock`). A read parses that block back (`parseNoteFromDescription`), and the
  read of Linear finds the notes of a client by a term that the block holds. A template, and every
  setting below, changes only the lines a person reads above the block. The anchor, the DOM path, the
  component, the viewport and the browser stay in the block, whatever is hidden from the text.
- **The settings live in `connectors.settings`**, the JSON column that already holds `showComments`
  and `stages` (FRU-102). No new table. A setting of the connector applies to every place it sends to.
  A setting that names something of one place (a state, a person, a label of one Linear team, a
  milestone of one repository) is kept under the key of that place, `places["<team>"]` or
  `places["<team>/<project>"]`, and wins over the setting of the connector. Two sites that send to the
  same team share it.
- **The screen shows only what the tool can do.** Each kind of connector declares what it takes
  (`capabilities`, below). A setting the tool does not take is not drawn, and the worker refuses it on
  save. Slack and an address of your own have no status, no assignee and no label.
- **A setting changes the notes that come after it.** The worker reads the settings when it creates
  the issue, and never writes an issue again because a setting changed.
- **Owners and admins set them** (`manage-workspace`), in a panel « Settings » of a destination, opened
  from its row in the tab « Destinations » of a site and from the panel of the connector. The panel
  says that the settings are shared by every site that sends to this place.
- **A setting that fails at the tracker does not lose the note.** A state that was removed, a person
  who left the team, a label that cannot be created: the issue is created without it, the log says
  which setting failed, and the destination shows « Action required » with the cause (FRU-640). A
  refusal of the whole issue keeps answering `502`, as today.
- **`docs/privacy.md` and `SECURITY.md` change with each setting that changes what is sent.** Turning
  a detail or the capture off removes it from the text of the issue and from the files sent, not from
  the block. `privacy.md` says what the product does today, so the pull request that ships a setting
  writes it there (FRU-744 for the template and the details), never a framing.

### What exists today

Measured on `main` at `581d4f86`.

- **No connector sends a status, an assignee, a priority or a milestone.** Every issue arrives in the
  default state of the tool. The labels are the labels of the read (`fruitback`, `fruitback:<client>`,
  `buildIssueLabels`), never labels of the team.
- **The title and the description come from one codec**, `markdown-description.ts` of
  `packages/shared`. `buildIssueTitle` takes the first line of the note, 80 characters at most.
  `buildIssueMetadata` writes the lines « Page », « Element » (selector and tag), « Component » (when the
  build gave one), « Viewport », « Reported by » and « Client ». `buildIssueDescription` puts the text,
  those lines, the caption and the block, in that order. Jira writes the same in ADF
  (`trackers/jira-adf.ts`), and Slack writes its own message (`trackers/slack.ts`). The DOM path, the
  user agent and the address of a picture are only in the block.
- **The per-connector settings are Linear's only.** `GET` and `POST …/connectors/<id>/settings` answer
  a Linear connector and nobody else (`console-connectors.ts`). Slack keeps which notes it posts in its
  sealed credential, chosen when it is connected.
- **A destination is a place, and only that.** `site_destinations` holds the connector, the team or the
  repository, the project, a label, and the `private` flag. `setDestinations` writes the whole list
  again at each save, so a setting kept on a row would have to make the round trip of every save.
- **The capture is taken in the browser.** The extension joins a capture of the element when the
  element is chosen (`element.png`, 24 px around it), and offers the visible window or an area on
  demand. The widget of a script joins nothing unless the site gives `captureScreenshot`, and the
  reporter turns it on. A note does not say whether a file is the element or the window.
- **The stage of an issue comes from the tracker.** The type of a Linear state, the category of a Jira
  status, the type of a ClickUp status, `state` of GitHub and GitLab, the completion of an Asana task.
  The statuses of a site re-attach a state to a stage ([statuses.md](statuses.md)).

### What each tool takes

| Setting                  | Linear    | GitHub            | GitLab            | Jira               | ClickUp        | Asana     | Slack   | Address | Fruitback |
| ------------------------ | --------- | ----------------- | ----------------- | ------------------ | -------------- | --------- | ------- | ------- | --------- |
| Status of arrival        | state     | no                | no                | a transition after | status         | section   | no      | no      | site      |
| Title and description    | yes       | yes               | yes               | yes, in ADF        | yes            | yes, text | message | no      | no        |
| Assignee                 | yes       | yes               | yes               | yes                | yes            | yes       | no      | no      | site      |
| Capture by default       | yes       | no file           | yes               | yes                | yes            | yes       | yes     | links   | no file   |
| Technical details        | yes       | yes               | yes               | yes                | yes            | yes       | yes     | no      | no        |
| Labels, priority, others | all three | labels, milestone | labels, milestone | labels, priority   | tags, priority | tags      | no      | no      | site      |

- **An address of your own receives the whole note**, as `rest-connector.md` says: the contract of
  that body is the note, so nothing of it is hidden.
- **Fruitback keeps its notes in the worker**, and a task already has a status, an assignee, a
  priority and labels (FRU-652). Defaults for a new task are a setting of the site, not of a connector
  (« site » in the table): FRU-751 below.
- **GitHub takes no file** (`store.ts`): the capture is not sent there today, and the setting is not
  drawn.
- **Jira creates an issue in the first status of its workflow.** Another status is a transition, made
  right after the create. A transition that the workflow refuses leaves the issue where it is, and
  says so.

### Each setting

**The status of arrival.** A list of the states of the place, read from the tracker as the screen of
the statuses of a site reads them (`trackerStates`), with the stage that each one maps to beside its
name. Empty, the default of the tool, as today. The stage of the note is then whatever the tracker says
at the next read: a note that arrives in « Todo » is « To do » at once, and leaves the filters of the
new notes. The panel says so under the list.

**The title and the description.** Two fields, with variables in double braces:

| Variable                                          | What it writes                                                      |
| ------------------------------------------------- | ------------------------------------------------------------------- |
| `{{note}}`, `{{note.first_line}}`                 | the text, all of it or its first line                               |
| `{{page.url}}`, `{{page.path}}`, `{{page.title}}` | the page                                                            |
| `{{element}}`                                     | the selector and the tag, as the line « Element » writes them       |
| `{{component}}`, `{{file}}`                       | the component and its file and line, when the build gave them       |
| `{{reporter}}`                                    | the name, and the address when the note has one, as « Reported by » |
| `{{viewport}}`, `{{browser}}`                     | the size of the window; the browser, only when `env` was sent       |
| `{{site}}`, `{{client}}`                          | the address of the site, its client id                              |

- **No logic**: no condition, no loop, no filter. A variable the list does not have is refused on save,
  with its name.
- **An empty variable writes nothing, and a line that is left empty is removed.** So « Component ·
  {{component}} » goes away on a production build. A title that comes out empty takes the title of
  today.
- **Empty fields are the codec of today.** The title is cut at the length of the tool (80 for Linear,
  250 for Jira, ClickUp and Asana). The block is written after the description, always.
- **The words of the template are the team's**: `FRUITBACK_TEAM_LOCALE` does not translate them. The
  values of the variables are the note's, as today.
- **A preview** under the fields fills them with a note of example, so the person sees what an issue
  will read before saving.

**The assignee.** A list of the people of the place, read from the tracker (the members of a Linear
team, the assignable people of a repository or a project), and « Nobody ». An issue is assigned
when it is created. A person the tracker refuses leaves the issue unassigned, and the destination says
so.

**The capture by default.** « Join a capture » on or off, and « The element » or « The visible
window ». It is a default of the composer: the person can still add or remove a file. It reaches the
browser in `destinations` of the read, beside `canAttach` (FRU-332, `destinations.ts`), so each place
says its own default: a change of the protocol, for a ticket of its own. Off, no capture is joined unless the person adds one. The worker does
not filter the files: it cannot tell a capture from a file the person chose.

**The technical details.** Five boxes, each one a line of the description: « Element » (the
selector), « Component » (the component and the file), « Viewport », « Browser » (when the site sent
`env`), and « Reported by ». The DOM path is in the block only, today and after. A box unticked removes
its line from the text, and its variable writes nothing in a template. The block keeps every field.

**Labels, a priority, a milestone.** A setting of the place, in the same panel, for the tools that
take them. The labels of the read (`fruitback`, `fruitback:<client>`) stay: a GitHub read finds the notes
by them.

### The data

```ts
// connectors.settings, beside showComments and stages
type DestinationSettings = {
  template?: { title?: string; description?: string }; // 200 and 4,000 characters at most
  details?: { element?: boolean; component?: boolean; viewport?: boolean; browser?: boolean; reporter?: boolean };
  capture?: { join: boolean; area: 'element' | 'window' };
  places?: Record<string, PlaceSettings>; // 200 places at most, keyed `<team>` or `<team>/<project>`
};
type PlaceSettings = {
  state?: string; // the id of a state, a status, a section; a transition for Jira
  assignee?: string; // the id of the person at the tracker
  labels?: string[]; // 10 at most
  priority?: string;
  milestone?: string;
};
```

- **Every field is optional, and an absent field is the behaviour of today.** A worker of before reads
  the column with `readConnectorSettings`, which keeps `showComments` and `stages` and ignores the
  rest. A save from a worker of before would drop the new fields, so the route that writes them keeps
  every field it does not change.
- **The worker checks each value against what the kind takes**, and against the tracker when it is an
  id (a state, a person, a label): the list the console offers is the list the worker accepts.

**What FRU-743 built** (the orchestrator decided the storage on 2026-11-28):

- **The column stays `text`, with JSON in it.** It is `text` since `0001_connector_settings`. Making it
  `jsonb` needs a migration, and the change gives nothing the transaction below does not give. So no
  migration, and no number taken from the sequence of migrations.
- **A save is a patch, merged in one transaction.** `setConnectorSettings` reads the row with
  `FOR UPDATE`, merges the patch (`applySettingsPatch`), and writes the result. A field the patch does
  not name stays, also a field that only a later worker knows: a worker of after does not lose its
  settings to a save of this one. `null` takes a field away, or a place. The places stay under
  `MAX_PLACES` (200) after the merge, or the save is refused. `stages` is replaced whole, as since FRU-102: the
  exceptions of a Linear are one value, and the console no longer sends them since FRU-368 (the
  stages are set per site). `account-conformance.fixture.ts` holds it.
- **`refused` belongs to the worker.** `noteSettingRefused` keeps, by place, the setting the tracker
  refused, its cause (300 characters at most), the first moment and the count of issues. A request
  that names `refused` is refused whole (`400 invalid-settings`), and `destination-settings.test.ts`
  holds it. A save with `place` in its body comes from the panel of that place, and ends its
  refusal.
- **`capabilities` is what the tool takes and this worker applies.** On `main`, a control never shows
  without an effect. A setting joins the list of a kind (`CAPABILITIES`, `destination-settings.ts`)
  in the change that applies it: the template and the details with FRU-744, the state of Linear with
  FRU-745. In FRU-743 the list of a Linear was `replies` (`showComments`, which works since FRU-102),
  and every other kind had none. A place whose connector lists nothing has no button « Settings ».
- **The routes.** `GET` and `POST …/connectors/<id>/settings` answer every kind, for `manage-workspace`.
  Both answer `{ settings, capabilities }`. A setting the kind does not list is refused with `400
  setting-not-taken` and its name. The list of the connectors carries `capabilities` too, so the tab
  « Destinations » draws its rows without one more read. `GET …/states` stays a Linear's only.

**What FRU-744 built:**

- **One renderer, in `packages/shared`** (`issue-text.ts`): the variables, `checkTemplate`,
  `renderTemplate`, and `detailShown`. `buildIssueTitle`, `buildIssueDescription` (through
  `issueProse`) and `templateValues` take `template` and `details` beside `locale`. The console draws
  its preview with the same functions and a note of example, so the preview is the issue.
- **Every tool that takes a description takes both**: Linear, GitHub, GitLab, ClickUp and Asana through
  the markdown codec, Jira through `buildAdfDescription`, and Slack in `slackMessage` (the title is the
  words of the link, the template the words under it). `withSettings` puts them on the policy of a
  creation; the queue of a receiver reads them from the connector at each attempt.
- **A box absent is today's line**: every line, and no line « Browser », which no description had
  before. The box « Browser » writes a line only when the site sent `env`.
- **A template that comes out empty is today's words**, as an empty title is today's title
  (`templatedDescription`): a note never arrives with no text because its variables were empty.
- **A template is refused on save** when it names a variable the list does not have (`400
  unknown-variable`, with the field and the name), and when a line opens a fenced block: that fence
  would pair with the fence of the block of the note.
- **The block is the last section, always.** `issue-text.test.ts` reads the note back from every
  template, every box and every language of `TEAM_WORDS`.
- **A batch of notes** (one issue for several notes, FRU-124) keeps the words of today: a template is
  the words of one note.

**What FRU-745 built:**

- **`state` joins the list of a Linear.** The panel of a Linear place reads the states of its team
  from `GET …/connectors/<id>/states` when it opens, each with the stage it maps to, and « The default
  of Linear ». It keeps the id under `places["<team>[/<project>]"].state`.
- **The worker checks the state on save**, against the states Linear lists for the team of the place
  now (`400 unknown-state`): the list the console offers is the list the worker accepts.
- **`issueCreate` takes `stateId`.** `withSettings` gives the store the places of its connector and a
  way to say a refusal. When Linear refuses the input with the state, the same issue is created
  without it: it arrives in the default state of the team, `noteSettingRefused` keeps the cause, and
  the place says « Action required » until its panel saves. When that second issue is refused too,
  the place itself is refused, and the answer is the `502` of before (FRU-640).
- **The stage of the note is whatever Linear says at the next read**: a note that arrives in « Todo »
  is « To do » at once, and leaves the new notes. The panel says so under the list.

**What FRU-746 built:**

- **`state` joins the lists of Jira, ClickUp and Asana.** The key of their place is the place itself
  (`<cloud>/<project>` of Jira, the list of ClickUp, the project of Asana): a plugin has no project
  beside it. `GET …/connectors/<id>/states?place=<key>` reads the states of that place with the
  `trackerStates` of its store, the read of the statuses of a site: the statuses of a Jira project and
  of a ClickUp list, the sections of an Asana project. « Completed » of Asana is no section, so it is
  not offered, and refused on save. `?place=` is required for a plugin: the panel asks for its own
  place, and one read of the tracker answers it. The key is resolved to its place by the destinations
  of the sites of the workspace, so a key `<team>/<project>` reads its team. The save checks the state
  against the place, read now (`400 unknown-state`), as for Linear; a key no site sends to has no
  state to check, and is refused.
- **Jira: a transition right after the create.** The issue opens in the first status of its workflow.
  The store reads the issue with its transitions (`?fields=status&expand=transitions`), makes none when
  the issue is there already, and else posts the transition that leads to the status. No transition
  that leads there, a transition Jira refuses (a field its screen requires), or a Jira that does not
  answer at that moment: the issue stays where it opened, it is returned with its files, and the place
  says « Action required » with the words of Jira. The note is never written twice.
- **ClickUp: `status` at the create.** The id kept is the name of the status in lower case, as the
  statuses of a site key it; the store sends the name the list gives now. A status no longer in the
  list is not sent: the task opens in the first status, and the place says so. A `400` of ClickUp with
  the status: the same task without it tells the status from the list, as for Linear.
- **Asana: `memberships` with the section.** A task that names a section joins its project through it.
  A `400` or a `404` with the section: the same task with `projects` alone tells the section from the
  project. Created, the section was refused; refused too, the project is, and the answer is the one
  of before.
- **The cause is the tracker's words** (`JiraAnswered`, `ClickupAnswered`, `AsanaAnswered` keep them),
  so the panel says what to change. `placeDefaultsOf` (`destination-settings.ts`) gives a store the
  settings of its place and a way to say a refusal that never rejects, and `createWithSettings` creates
  again without the setting refused (the helpers of FRU-747, shared).
- **GitHub and GitLab have no status of arrival.** Their panel says it in one line under « When an
  issue arrives » (frame C). Slack draws nothing there.

**What FRU-747 built:**

- **`assignee` joins the list of Linear, GitHub and GitLab.** The panel of a place reads its people
  from `GET …/connectors/<id>/people?place=<key>` when it opens, and offers them after « Nobody »: the
  active members of a Linear team, the assignable people of a GitHub repository (`GET
  /repos/{owner}/{repo}/assignees`, with the token a note of that repository uses), and the active
  members of a GitLab project with the ones of its groups (`GET /projects/:id/members/all`). The id
  kept is what the tracker takes to assign: the id of a Linear user, a GitHub login, a GitLab number.
- **The route answers a place a site of the workspace sends to, and no other** (`404`): a workspace
  cannot read the people of a team or a repository it does not send to. The save checks the assignee
  against the same list (`400 unknown-assignee`).
- **A plugin lists people with `people(access, place)`** (`TrackerPlugin`), and its store reads
  `places[…].assignee` from the policy. GitLab has it; Jira, ClickUp and Asana follow (FRU-748).
- **One way to drop a refused setting, for every tracker** (`createWithSettings`,
  `destination-settings.ts`). The issue is created with every setting of the place; when the tracker
  refuses the input, again without the last one, then the one before. The first creation that goes
  through blames the setting it left out last. A creation with no setting that is refused too is a
  refusal of the place, the `502` of before. With a state and an assignee both refused, the state is
  blamed first, and the assignee at a later note, once the state is changed.
- **A person the tracker leaves out with no error is a refusal too.** GitHub drops an assignee the
  App may not set (« Create an issue »), and GitLab can leave out a user who is not a member; both
  answer `201`. The answer of the creation is read, and an assignee missing from it makes the place
  « Action required », with no second creation. A login GitHub does not know is a `422`, and Linear
  refuses a user it does not find with `INPUT_ERROR`. Read in the documentation of each tool, not
  measured on a real one: the tests use the fakes of the repository.
- **A batch of notes** (FRU-124) keeps the issues of today: no state and no assignee, as since
  FRU-745.

**What FRU-748 built:**

- **`assignee` joins the list of Jira, ClickUp and Asana**, through `people(access, place)` of each
  plugin and `places[…].assignee` of the policy, as GitLab in FRU-747. The route, the check on save
  and the panel are the ones of FRU-747.
- **Jira**: the people are « Find users assignable to issues » (`GET /user/assignable/search?project=`),
  active, of an Atlassian account (no app, no customer). Jira filters a window of its users up to the
  thousandth, so a short page is not the last one: the read stops at an empty page. The issue takes
  `fields.assignee: { id: <accountId> }`, as the example of « Create issue » writes it. A `400` drops
  it, and the cause is the words of Jira (`errors.assignee`).
- **ClickUp**: the people are the members of the Workspace that holds the list (« Get Teams »), as the
  documentation of « Create Task » says to find the ids of `assignees`. « Get List Members » gives only
  the people with an explicit access to the list. A member who cannot reach the list is refused
  (`400`) or left out of the answer, and both make the place « Action required ».
- **Asana**: the people are the users who are members of the project, « Get memberships »
  (`GET /memberships?parent=`, every page; « Get memberships from a project » is deprecated). A team
  member is left out. The task takes `assignee`, its answer is asked with `opt_fields=assignee`, and a
  `400` (« Not a user in Organization ») or an answer with no such assignee makes the place « Action
  required ».
- **A kept value that the tool cannot read is not sent**: a ClickUp id that is no number, an Asana
  gid that is no gid. The task is created unassigned, and the place says so.
- **The classes of an answer of the tool** (`JiraAnswered`, `ClickupAnswered` with `said`,
  `AsanaAnswered`) are the ones of FRU-746, written the same way, so that the two changes meet.
- Read in the documentation of each tool on 2026-11-30, not measured on a real one: the tests use the
  fakes of the repository. To measure on a real tool: that Jira answers `assignable/search` with
  `project` alone, and the words and status of a refused assignee in ClickUp.

**What FRU-749 built:**

- **`labels`, `priority` and `milestone` join the lists of the kinds that take them**: Linear all
  three, GitHub and GitLab labels and a milestone, Jira labels and a priority, ClickUp tags and a
  priority, Asana tags. They are settings of the place, `places["<key>"]`, ids at the tracker: the id
  of a Linear label, the name of a GitHub, GitLab or Jira label or of a ClickUp tag, the gid of an
  Asana tag; the number of a Linear or ClickUp priority (1 to 4), the id of a Jira priority; the id of
  a Linear milestone of the project of the place, the number of a GitHub milestone, the id of a GitLab
  one. Ten labels at most (`MAX_LABELS`).
- **`GET …/connectors/<id>/options?place=<key>`** answers what the place offers, read from the tracker
  now, only the lists of what the kind takes: `labels`, `priorities`, `milestones`. A place no site of
  the workspace sends to is `404`. The labels of the read (`fruitback`, `fruitback:<client>`, the
  label of a page) are never offered (`isReadLabel`), and a Linear group is no label. A Linear place
  with no project offers no milestone, and the panel draws no list for it. A plugin answers it with
  `options` of `TrackerPlugin`.
- **The save checks each value against that list** (`400 unknown-label`, `unknown-priority`,
  `unknown-milestone`, with the value): the list the console offers is the list the worker accepts.
- **The labels of the read always stay.** Every store adds the labels of the place after them, and a
  creation that leaves the labels of the place out keeps them: a read still finds the note.
- **A refusal keeps the note.** Each store creates through `createWithSettings`, which leaves out the
  last setting first (milestone, priority, labels, then the state): Linear on an `INPUT_ERROR`,
  GitHub on a `422`, GitLab on a `400`, a `422`, or a `404` (a milestone it does not find reads as the
  project's: the issue with no setting tells them apart), Jira on a `400`, ClickUp on a `400`, Asana
  on a `400` or a `404`. A tool that drops a value with no error is read back: a label GitHub or GitLab
  did not set, a GitLab milestone, a ClickUp tag that left the space (ClickUp drops it, so it is not
  sent). The place says « Action required » with the setting and the cause.

**What FRU-751 built** (decision 4, a setting of the site):

- **One column, `sites.task_defaults`**, text with JSON in it, as `connectors.settings` (`0067`): the
  status (a key of the worker's store of the site, with no `own:`), the assignee (an account), the
  priority and the labels (ids of the workspace). NULL is none: a note arrives as before, in `new`,
  with nobody, no priority and no label. `readTaskDefaults` reads it leniently: a field that is not
  right is left out, never a throw, so no note is refused for the column.
- **The routes.** `GET` and `POST …/sites/<id>/task-defaults`, for `manage-sites`, answer
  `{ defaults, gone }`. A save writes the defaults whole (`readTaskDefaultsBody`, the status written
  `own:<key>`), checked as « New task » checks a task, with the same refusals (`409 status-changed`,
  `status-hidden`, `not-member`, `unknown-label`). A worker that keeps no task refuses the write.
- **The store applies them, in the transaction of the note** (`insert` of `notes-postgres.ts`), for a
  client with no connector only: a note sent on to an address has a destination. One read of the
  site row; a site with no default costs nothing more. `resolveTaskDefaults` checks each default
  against the workspace now: a status removed or hidden, a person who left, a label removed is left
  out, the note still arrives, and `gone` names it. The console then says « Action required » on the
  row « Fruitback » until a save.
- **The index takes them from the row** (`keptTaskColumns` of `notes-index-postgres.ts`): its stage,
  the assignee, the priority and the labels, as `createTask` writes them, so the filters and the
  groups of the list see the task as it arrived. A note of a tracker keeps the stage `new` of before.
- **Where it is set**: the tab « Destinations » of a site with no destination draws a row « Fruitback »,
  with « Settings ». The panel reads the statuses of the site, the members and the labels of the
  workspace, as « New task » reads them.

**What FRU-750 built:**

- **`capture` joins the list of every kind that takes the files of a note**: Linear, GitLab, Jira,
  ClickUp, Asana, Slack and an address. Not GitHub, which takes no file: its panel says so in one line.
  The column and its check (`captureOf`) were there since FRU-743.
- **The store says it**: `withSettings` puts `capture` on the store of a tracker, and so does the store
  of a receiver (an address, Slack). The routed store answers `captureFor(client)`, and
  `captureDefault` of `store.ts` gives nothing for a store that takes no file.
- **The read says it**, beside `canAttach` and to the same readers only (`filesOf` of
  `feedback-routes.ts`): at the top for the first place, and in each entry of `destinations`. Absent:
  the composer of before, which joins the element. It is a default of the composer, so the worker
  filters no file.
- **The extension first** (decision 2): `shotOf` of `embed.ts` takes the element, the visible window,
  or none. The widget of a script joins a capture only through `captureScreenshot`, as before.

### The decisions

The orchestrator decided where the settings live, what a template touches, and that hiding a detail
hides only the text. It took the five recommendations below on 2026-11-28.

1. **A setting of a place is shared by every site that sends there.** It is the convention of a team
   in its tool, and a site that wants other settings sends to another project or another team. The
   panel says it.
2. **« Capture by default » is for the extension first.** The widget of a script joins a capture only
   through `captureScreenshot`, which the site gives, and its reporter already turns it on. The widget
   can follow when it takes captures of its own.
3. **A template replaces the lines of the details.** A template that wants « Component » writes
   `{{component}}`, and the boxes then only empty the variables. Without a template, the boxes remove
   the lines of today.
4. **The defaults of a task that Fruitback keeps (status, assignee) are not here.** They are a setting
   of the site, in a ticket of their own (FRU-751): Fruitback is not a connector, and has no
   `connectors.settings`.
5. **A refused status, assignee or label makes the destination « Action required »**, with the cause,
   until a save of the settings. It is the only way the team learns that its issues lost a setting.

### The tickets

One ticket per setting, and one per group of tools where the API differs. FRU-743 comes first.

| Ticket  | What                                                                                        | Critical |
| ------- | ------------------------------------------------------------------------------------------- | -------- |
| FRU-743 | The base: `connectors.settings` for every kind, the panel « Settings », « Action required » | yes      |
| FRU-744 | The template of the title and the description, and the boxes of the details                 | yes      |
| FRU-745 | The status of arrival in Linear                                                             | no       |
| FRU-746 | The status of arrival in Jira (a transition), ClickUp and Asana (a section)                 | no       |
| FRU-747 | The assignee by default in Linear, GitHub and GitLab                                        | no       |
| FRU-748 | The assignee by default in Jira, ClickUp and Asana                                          | no       |
| FRU-749 | Labels, a priority and a milestone by default                                               | no       |
| FRU-750 | The capture joined by default, in the extension                                             | yes      |
| FRU-751 | The defaults of a task that Fruitback keeps, a setting of the site (decision 4)             | yes      |
