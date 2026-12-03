import { type AccountStore } from './accounts.ts';
import { type AttachmentStore } from './attachments.ts';
import { authFor } from './auth.ts';
import type { ConnectStore } from './connect.ts';
import { type TxtResolver, recheckDomains } from './domain-proof.ts';
import { type WorkerConfig, type WorkerEnv, readConfig } from './env.ts';
import { type AdminLinks, firstAdminLines } from './first-admin.ts';
import type { InstanceAdminReads } from './instance-admin.ts';
import { type Kv, processKv } from './kv.ts';
import { type Mailer, createTemMailer } from './mail.ts';
import type { NoteIndex } from './notes-index.ts';
import type { DoneNotices } from './done-notices.ts';
import type { HeldNotes } from './held-notes.ts';
import type { VisitorAddresses } from './visitor-addresses.ts';
import type { NoteVersions } from './note-versions.ts';
import { type DeletedNotes, sweepAndForget } from './deleted-notes.ts';
import type { DemoNotes } from './demo-site.ts';
import { DEV_DATABASE_URL } from './postgres.ts';
import {
  postgresAccountStore,
  postgresConnectStore,
  postgresInstanceAdmin,
  postgresKv,
  postgresDoneNotices,
  postgresHeldNotes,
  postgresVisitorAddresses,
  postgresNoteVersions,
  postgresDeletedNotes,
  postgresDemoNotes,
  postgresNoteIndex,
  postgresAttachmentStore,
  postgresSessionStore,
} from './postgres-stores.ts';
import { type Send, deliverDue } from './rest-connector.ts';
import type { SessionStore } from './session.ts';
import type { NoteStore } from './store.ts';

/**
 * What this worker opens from its configuration (FRU-363): its stores, its `Kv`, what sends its mail,
 * and the two passes that `server.ts` runs on a timer. Out of `app.ts`, which exports them again:
 * `server.ts`, `cli.ts` and the tests read them there.
 */

/**
 * Which store this process writes to (FRU-29, FRU-33).
 *
 * It was a `Pick<typeof realLinear, 'createNoteIssue' | 'fetchNoteIssues'>` — an interface
 * discovered by accident — then a branch on a `fakeLinear` boolean with Linear's three credentials
 * read straight off the config. Both are gone: the provider was selected and validated at boot
 * (`stores.ts`), and this is only where it is built. SQLite (FRU-31) and GitHub (FRU-32) each
 * added an entry to the registry and nothing here.
 *
 * A dev-only store cannot win in production: `readStoreConfig` refuses it at boot rather than
 * letting the process start.
 */
export function storeFor(config: WorkerConfig): NoteStore {
  return config.store.create();
}

/**
 * The extension's session store, or `undefined` when this worker runs without one (FRU-42).
 *
 * Deliberately not built from `config.store`: sessions are credentials and notes are not, so they
 * never share a backend. They are in the database of the accounts (FRU-142), and in no file since
 * FRU-226.
 */
export function sessionStoreFor(config: WorkerConfig): SessionStore | undefined {
  return config.databaseUrl === undefined ? undefined : postgresSessionStore(config.databaseUrl, config.databaseSchema);
}

/**
 * Where the requests of the extension wait for a person to approve them (FRU-238): the database of
 * the accounts, or nowhere. A worker with no accounts has nobody to approve.
 */
export function connectStoreFor(config: WorkerConfig): ConnectStore | undefined {
  return config.databaseUrl === undefined ? undefined : postgresConnectStore(config.databaseUrl, config.databaseSchema);
}

/** What the links of an administrator need of this worker, or `undefined` when it signs nobody in (FRU-221). */
export function adminLinksFor(config: WorkerConfig): AdminLinks | undefined {
  const auth = authFor(config);
  const accounts = accountStoreFor(config);
  if (auth === undefined || accounts === undefined || config.consoleUrl === undefined) return undefined;

  return { auth, kv: kvFor(config), owners: () => accounts.owners(), consoleUrl: config.consoleUrl };
}

/**
 * Writes the sign-in link of the first administrator in the log, on a worker that names one and whose
 * instance has no owner yet (FRU-221). `server.ts` calls it when the server listens. It never
 * rejects: the next start tries again. Its error names no token.
 */
export async function announceFirstAdmin(
  config: WorkerConfig,
  log: (line: string) => void = (line) => console.log(`[fruitback] ${line}`),
): Promise<void> {
  const links = config.firstAdmin === undefined ? undefined : adminLinksFor(config);
  if (config.firstAdmin === undefined || links === undefined) return;
  try {
    for (const line of await firstAdminLines(links, config.firstAdmin)) log(line);
  } catch (error) {
    console.error(
      `[fruitback] the sign-in link of FRUITBACK_FIRST_ADMIN was not made: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * The mailer of the worker of development (FRU-604): `dev-worker.fixture.ts` gives one that keeps
 * what it would send, for `GET /__dev/mail`. Nothing else calls `provideDevDoneMailer`, and only the
 * messages of a note done use it: the sign-in by link stays off in development.
 */
let devDoneMailer: Mailer | undefined;

export function provideDevDoneMailer(mailer: Mailer): void {
  devDoneMailer = mailer;
}

/** What writes to the person who left a note done (FRU-604): the mailer of the worker, else the one of development. */
export function doneMailerFor(config: WorkerConfig): Mailer | undefined {
  return mailerFor(config) ?? (config.databaseUrl === DEV_DATABASE_URL ? devDoneMailer : undefined);
}

/** What sends the e-mail of this worker, or `undefined` when it sends none (FRU-98). */
export function mailerFor(config: WorkerConfig): Mailer | undefined {
  return config.mail === undefined ? undefined : createTemMailer(config.mail);
}

/** The accounts of this worker, or `undefined` when its clients come from the env (FRU-96). */
export function accountStoreFor(config: WorkerConfig): AccountStore | undefined {
  return config.databaseUrl === undefined ? undefined : postgresAccountStore(config.databaseUrl, config.databaseSchema);
}

/**
 * Where this worker keeps the state of its rate limiter and of its read cache (FRU-67).
 *
 * **A worker with a database keeps it there**, so its replicas share one limit; a worker without one
 * keeps it in the memory of the process, as before. No variable chooses: the database is the one
 * store that replicas share. One instance for the process either way.
 */
export function kvFor(config: Pick<WorkerConfig, 'databaseUrl' | 'databaseSchema'>): Kv {
  return config.databaseUrl === undefined ? processKv() : postgresKv(config.databaseUrl, config.databaseSchema);
}

/** What the administrator of the instance reads (FRU-261): the database of the accounts. */
export function instanceAdminFor(config: WorkerConfig): InstanceAdminReads | undefined {
  return config.databaseUrl === undefined
    ? undefined
    : postgresInstanceAdmin(config.databaseUrl, config.databaseSchema);
}

/** Where this worker keeps the pictures of the notes: its database, or nowhere (FRU-44). */
/** The index of the notes of a worker with a database (FRU-237), or none: `notes-index.ts`. */
export function noteIndexFor(config: WorkerConfig): NoteIndex | undefined {
  return config.databaseUrl === undefined ? undefined : postgresNoteIndex(config.databaseUrl, config.databaseSchema);
}

/** Who to tell when a note is done (FRU-604), for a worker with a database: `done-notices.ts`. */
export function doneNoticesFor(config: WorkerConfig): DoneNotices | undefined {
  return config.databaseUrl === undefined ? undefined : postgresDoneNotices(config.databaseUrl, config.databaseSchema);
}

/** The notes of visitors that wait for a member (FRU-704), for a worker with a database: `held-notes.ts`. */
export function heldNotesFor(config: WorkerConfig): HeldNotes | undefined {
  return config.databaseUrl === undefined ? undefined : postgresHeldNotes(config.databaseUrl, config.databaseSchema);
}

/** The confirmed browsers of the sites (FRU-705), for a worker with a database: `visitor-addresses.ts`. */
export function visitorAddressesFor(config: WorkerConfig): VisitorAddresses | undefined {
  return config.databaseUrl === undefined
    ? undefined
    : postgresVisitorAddresses(config.databaseUrl, config.databaseSchema);
}

/** The versions of the notes (FRU-704), for a worker with a database: `note-versions.ts`. */
export function noteVersionsFor(config: WorkerConfig): NoteVersions | undefined {
  return config.databaseUrl === undefined ? undefined : postgresNoteVersions(config.databaseUrl, config.databaseSchema);
}

/** « Deleted notes » (FRU-704), for a worker with a database: `deleted-notes.ts`. */
export function deletedNotesFor(config: WorkerConfig): DeletedNotes | undefined {
  return config.databaseUrl === undefined ? undefined : postgresDeletedNotes(config.databaseUrl, config.databaseSchema);
}

/**
 * Erases the notes their visitors deleted once the days of their site ran out (FRU-704). `server.ts`
 * calls it on the timer of the sweep of `done_notices`. Answers how many went.
 */
export async function sweepDeletedNotes(env: WorkerEnv, now: number = Date.now()): Promise<number> {
  const config = readConfig(env);
  if (!config.ok) return 0;

  const deleted = deletedNotesFor(config.config);

  return deleted === undefined ? 0 : sweepAndForget(deleted, kvFor(config.config), now);
}

/** The notes of the demo site of the landing (FRU-645), for a worker with a database: `demo-site.ts`. */
export function demoNotesFor(config: WorkerConfig): DemoNotes | undefined {
  return config.databaseUrl === undefined ? undefined : postgresDemoNotes(config.databaseUrl, config.databaseSchema);
}

/**
 * Erases the notes of the demo site that are older than an hour (FRU-645), then drops the cached reads of
 * their pages. `server.ts` calls it every `DEMO_SWEEP_MS`. Answers how many went; none on a worker that
 * names no demo site.
 */
export async function sweepDemoNotes(env: WorkerEnv, now: number = Date.now()): Promise<number> {
  const config = readConfig(env);
  if (!config.ok || config.config.demoSite === undefined) return 0;
  const demo = demoNotesFor(config.config);
  if (demo === undefined) return 0;
  const site = config.config.demoSite;

  return sweepAndForget({ sweep: (at) => demo.sweep(site, at) }, kvFor(config.config), now);
}

/**
 * Removes the notes of visitors that waited for a member longer than `HELD_NOTE_KEEP_MS` (FRU-704).
 * `server.ts` calls it on a timer, with the sweep of `done_notices`. Answers how many went.
 */
export async function sweepHeldNotes(env: WorkerEnv, now: number = Date.now()): Promise<number> {
  const config = readConfig(env);
  if (!config.ok) return 0;

  return (await heldNotesFor(config.config)?.sweep(now)) ?? 0;
}

export function attachmentStoreFor(config: WorkerConfig): AttachmentStore | undefined {
  return config.databaseUrl === undefined
    ? undefined
    : postgresAttachmentStore(config.databaseUrl, config.databaseSchema);
}

/**
 * One pass over the notes that wait to be sent to the address a workspace connected (FRU-122).
 *
 * The server calls it on a timer. It is here and not in `server.ts` so a test reaches it with no
 * socket: it reads the same configuration as a request does.
 */
/**
 * Asks the DNS again for the proofs of the domains that were not asked for `RECHECK_MS` (FRU-103).
 * `server.ts` calls it on a timer, like `deliverPending`.
 */
export async function recheckPending(env: WorkerEnv, resolve: TxtResolver, now?: () => number): Promise<void> {
  const config = readConfig(env);
  const accounts = config.ok ? accountStoreFor(config.config) : undefined;
  if (!config.ok || accounts === undefined) return;

  await recheckDomains(accounts, resolve, (now ?? Date.now)());
}

/**
 * Removes the rows of `done_notices` whose time ran out (FRU-604): the address of a visitor whose
 * note was not done in `DONE_NOTICE_KEEP_MS`. `server.ts` calls it on a timer. Answers how many went.
 */
export async function sweepDoneNotices(env: WorkerEnv, now: number = Date.now()): Promise<number> {
  const config = readConfig(env);
  if (!config.ok) return 0;

  return (await doneNoticesFor(config.config)?.sweep(now)) ?? 0;
}

export async function deliverPending(
  env: WorkerEnv,
  send: Send,
  now?: () => number,
  /** The accounts a test opened, as `RequestContext.accounts`. Absent, the ones of the environment. */
  held?: AccountStore,
): Promise<void> {
  const config = readConfig(env);
  if (!config.ok) return;
  const accounts = held ?? accountStoreFor(config.config);
  if (accounts === undefined) return;

  const attachments = attachmentStoreFor(config.config);
  await deliverDue({
    accounts,
    secretsKey: config.config.secretsKey,
    send,
    ...(attachments === undefined ? {} : { attachments }),
    ...(config.config.publicUrl === undefined ? {} : { publicUrl: config.config.publicUrl }),
    ...(now === undefined ? {} : { now }),
    // What a plugin that receives (FRU-624, Slack) posts with. `trackerAccess` takes the same `fetch`
    // by default; it is written here so that the loop says it (review of #871).
    http: fetch,
  });
}
