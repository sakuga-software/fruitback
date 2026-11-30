import { createServer } from 'node:http';
import { sql } from 'drizzle-orm';
import { createPostgresAccountStore } from './accounts-postgres.ts';
import { handleRequest } from './app.ts';
import { authConfigOf, authOptions, startAuth } from './auth.ts';
import { type WorkerEnv, readConfig } from './env.ts';
import { firstAdminLines } from './first-admin.ts';
import { FUNNEL_OFF, createFunnel } from './analytics.ts';

/** The key and the host of the PostHog of a process of this file (FRU-755): no project has them. */
export const TEST_POSTHOG_KEY = 'phc_test_key_of_no_project';
export const TEST_POSTHOG_HOST = 'https://posthog.test';
import { createMemoryKv } from './kv.ts';
import { createLinearFake, installLinearFake } from './linear-fake.fixture.ts';
import { createPostgresNoteIndex } from './notes-index-postgres.ts';
import { createPostgresInstanceAdmin } from './instance-admin-postgres.ts';
import { createPostgresKv } from './kv-postgres.ts';
import type { MailMessage } from './mail.ts';
import { databaseOn, startPglite } from './pglite.fixture.ts';
import { migrate } from './postgres-migrate.ts';
import { createPostgresConnectStore, createPostgresSessionStore } from './session-postgres.ts';

/**
 * A worker of the Cloud for a test that drives the console in a browser (FRU-148): accounts and
 * sessions in PostgreSQL (PGlite), and a mailer that keeps what it was asked to send.
 *
 * **Run as a process, it listens on a port of its own** (`node cloud-worker.fixture.ts`, with
 * `CLOUD_WORKER` as JSON): Playwright compiles a spec as CommonJS and cannot import the worker, which
 * is ES modules. The spec starts this file, and hands it each request the console sends to the
 * address of the worker. `/__test/sent` and `/__test/received` answer what a test reads: the mail,
 * and the requests. `/__test/crowd` fills a workspace with members and invitations (FRU-496).
 * `/__test/tracker` answers what the fake Linear received, with the option `linear` (FRU-752), and
 * `/__test/linear-consent?challenge=` the code that its consent gives for that PKCE challenge. It
 * imports nothing of vitest.
 */
export async function cloudWorker(options: {
  consoleUrl: string;
  publicUrl: string;
  /** `false`: a worker that sends no e-mail, whose first administrator gets a link another way (FRU-221). */
  mail?: boolean;
  /**
   * `true`: the index of the notes, on the database of the worker, as a worker with a database has
   * it: the Notes screen reads its list (FRU-723). Without it, the list answers `404`.
   */
  index?: boolean;
  /**
   * `true`: a Linear that the workspace can connect by OAuth (FRU-752), the fake of the bench in
   * front of the `fetch` of this process, so no request reaches Linear. The consent page of Linear is
   * the test's own: it sends the browser back to the callback with a code.
   */
  linear?: boolean;
  /** With `linear`: how many teams its Linear has (FRU-753). One by default. */
  linearTeams?: number;
  /**
   * `true`: the funnel of the Cloud is on (FRU-755), and sends to a PostHog of this process, which
   * keeps each body it takes: `/__test/posthog` answers them. No request leaves the machine.
   */
  posthog?: boolean;
}) {
  // From the data folder of `initdb` on disk: each spec starts a worker, and `initdb` costs 1.5 to
  // 2.5 s of CPU each time on a loaded machine (measured). The first worker writes the file.
  const instance = await startPglite();
  const database = await databaseOn(instance);
  await migrate(database);
  const env: WorkerEnv = {
    FRUITBACK_STORE: 'memory',
    ALLOWED_ORIGINS: options.consoleUrl,
    FRUITBACK_IDENTITY_SECRET: 'an-identity-secret-of-a-browser-test!!',
    // Port 1 of this machine: nothing listens there. The stores of the case are handed to each request.
    FRUITBACK_DATABASE_URL: 'postgres://fruitback:not-a-password@127.0.0.1:1/fruitback',
    FRUITBACK_CONSOLE_URL: options.consoleUrl,
    FRUITBACK_PUBLIC_URL: options.publicUrl,
    RATE_LIMIT_PER_MINUTE: '2000',
    FRUITBACK_AUTH_SECRET: 'a-secret-of-better-auth-for-a-browser-test',
    // As on the Cloud: the specs sign several people in.
    FRUITBACK_SIGN_UP: 'anyone',
    ...(options.linear === true
      ? {
          // A connector keeps its token sealed with this key; neither value is a secret of anybody.
          FRUITBACK_SECRETS_KEY: 'a-secrets-key-of-a-browser-test-only!!',
          FRUITBACK_LINEAR_OAUTH: 'a-client-of-a-test:a-secret-of-a-test',
        }
      : {}),
  };
  const config = readConfig(env);
  if (!config.ok) throw new Error(`The worker of a test is misconfigured: ${config.missing.join(', ')}`);
  const settings = authConfigOf(config.config);
  const accounts = createPostgresAccountStore(database);
  const sessions = createPostgresSessionStore(database);
  const connectStore = createPostgresConnectStore(database);
  const instanceAdmin = createPostgresInstanceAdmin(database);
  const noteIndex = options.index === true ? createPostgresNoteIndex(database) : undefined;
  const posthog: unknown[] = [];
  const funnel =
    options.posthog === true
      ? createFunnel(
          { key: TEST_POSTHOG_KEY, host: TEST_POSTHOG_HOST },
          {
            accounts,
            http: async (_url, init) => {
              posthog.push(JSON.parse(String(init?.body)));

              return new Response('{"status":"Ok"}');
            },
          },
        )
      : FUNNEL_OFF;
  const auth =
    settings === undefined
      ? undefined
      : await startAuth(
          await authOptions(settings, await database.pool(), sessions, createPostgresKv(database), accounts, funnel),
        );
  const kv = createMemoryKv();
  const linear = options.linear === true ? createLinearFake({ teams: options.linearTeams ?? 1 }) : undefined;
  if (linear !== undefined) installLinearFake(linear);
  const sent: MailMessage[] = [];
  const received: { method: string; path: string; authorization: boolean; cookie: boolean }[] = [];

  return {
    /** Every message the worker was asked to send, in order: a test reads its link here. */
    sent,
    /** Every request the worker answered: its path, and whether it had a token or a cookie. */
    received,
    /** Every body the PostHog of this process took (FRU-755), in order. Empty without `posthog`. */
    posthog,
    /** What the fake Linear received: the issues above all. Empty without the option `linear`. */
    tracker: () => linear?.received() ?? { issues: [], uploads: [], puts: [], attachments: [] },
    /** The code of a consent at the fake Linear, for the PKCE `challenge` of the authorize address. */
    consent: (challenge: string): string | undefined => linear?.consent(challenge),
    handle(request: Request): Promise<Response> {
      received.push({
        method: request.method,
        path: new URL(request.url).pathname,
        authorization: request.headers.has('Authorization'),
        cookie: request.headers.has('Cookie'),
      });

      return handleRequest(request, env, {
        clientIp: '127.0.0.1',
        accounts,
        sessionStore: sessions,
        connectStore,
        instanceAdmin,
        ...(options.mail === false
          ? {}
          : { mailer: { send: async (message: MailMessage) => void sent.push(message) } }),
        kv,
        funnel,
        ...(auth === undefined ? {} : { auth }),
        ...(noteIndex === undefined ? {} : { noteIndex }),
      });
    },
    /**
     * The lines that a worker with `FRUITBACK_FIRST_ADMIN` writes in its log when it starts
     * (FRU-221), or `[]` once a workspace has an owner. No route of the worker gives them: the
     * process of a test does.
     */
    firstAdminLines(email: string): Promise<string[]> {
      if (auth === undefined) throw new Error('The worker of a test has no better-auth');

      return firstAdminLines({ auth, kv, owners: () => accounts.owners(), consoleUrl: options.consoleUrl }, email);
    },
    /**
     * `members` people who joined `workspace` and `invitations` invitations of its owner that wait,
     * written in the tables as the seed of a bench writes them (FRU-496): a workspace past the
     * hundred members and the hundred invitations of the organization plugin. Member `n` is
     * « Person n », `p<n>@crowd.test`, and joined `n` seconds after the owner; invitation `n` goes to
     * `invitee<n>@client.test`.
     */
    async crowd(workspace: string, members: number, invitations: number): Promise<void> {
      await database.run((db) =>
        db.execute(sql`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
          SELECT 'crowd' || n, 'Person ' || n, 'p' || n || '@crowd.test', true, now(), now()
          FROM generate_series(1, ${members}::int) n`),
      );
      await database.run((db) =>
        db.execute(sql`INSERT INTO member (id, "organizationId", "userId", role, "createdAt")
          SELECT 'crowd' || n, ${workspace}, 'crowd' || n, 'member', now() + n * interval '1 second'
          FROM generate_series(1, ${members}::int) n`),
      );
      await database.run((db) =>
        db.execute(sql`INSERT INTO invitation
            (id, "organizationId", email, role, status, "expiresAt", "createdAt", "inviterId", mailed)
          SELECT 'crowd' || n, ${workspace}, 'invitee' || n || '@client.test', 'member', 'pending',
                 now() + interval '7 days', now() + n * interval '1 second',
                 (SELECT "userId" FROM member WHERE "organizationId" = ${workspace} AND role = 'owner' LIMIT 1), true
          FROM generate_series(1, ${invitations}::int) n`),
      );
    },
    async close(): Promise<void> {
      await instance.close();
    },
  };
}

/** The process a spec starts: see the header. It prints its port, and stops with its parent. */
if (process.argv[1] === import.meta.filename) {
  const options = JSON.parse(process.env.CLOUD_WORKER ?? '{}') as Parameters<typeof cloudWorker>[0];
  const worker = await cloudWorker(options);
  const server = createServer(async (incoming, outgoing) => {
    const path = incoming.url ?? '/';
    if (path.startsWith('/__test/first-admin?')) {
      const email = new URL(path, 'http://test.invalid').searchParams.get('email') ?? '';
      const body = JSON.stringify(await worker.firstAdminLines(email));
      outgoing.writeHead(200, { 'Content-Type': 'application/json' }).end(body);

      return;
    }
    if (path.startsWith('/__test/crowd?')) {
      const asked = new URL(path, 'http://test.invalid').searchParams;
      await worker.crowd(
        asked.get('workspace') ?? '',
        Number(asked.get('members') ?? 0),
        Number(asked.get('invitations') ?? 0),
      );
      outgoing.writeHead(204).end();

      return;
    }
    if (path.startsWith('/__test/linear-consent?')) {
      const challenge = new URL(path, 'http://test.invalid').searchParams.get('challenge') ?? '';
      const code = worker.consent(challenge);
      outgoing
        .writeHead(code === undefined ? 404 : 200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ code }));

      return;
    }
    if (path === '/__test/tracker') {
      outgoing.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(worker.tracker()));

      return;
    }
    const kept: Record<string, unknown[]> = {
      '/__test/sent': worker.sent,
      '/__test/received': worker.received,
      '/__test/posthog': worker.posthog,
    };
    if (Object.hasOwn(kept, path)) {
      const body = JSON.stringify(kept[path]);
      outgoing.writeHead(200, { 'Content-Type': 'application/json' }).end(body);

      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) chunks.push(chunk as Buffer);
    const headers = new Headers();
    for (const [name, value] of Object.entries(incoming.headers)) {
      if (name === 'host') continue;
      for (const each of Array.isArray(value) ? value : [value ?? '']) headers.append(name, each);
    }
    const answer = await worker.handle(
      new Request(new URL(path, options.publicUrl), {
        method: incoming.method ?? 'GET',
        headers,
        ...(['GET', 'HEAD'].includes(incoming.method ?? 'GET') ? {} : { body: Buffer.concat(chunks) }),
      }),
    );
    const out: Record<string, string | string[]> = {};
    answer.headers.forEach((value, name) => {
      if (name !== 'set-cookie') out[name] = value;
    });
    const cookies = answer.headers.getSetCookie();
    if (cookies.length > 0) out['set-cookie'] = cookies;
    outgoing.writeHead(answer.status, out).end(Buffer.from(await answer.arrayBuffer()));
  });
  // WARNING: the server never closes a connection that waits (FRU-275). Node closes one after five
  // seconds of silence; `route.fetch` of a spec keeps it to send the next request on it, and a request
  // sent as the server closes it ends on ECONNRESET. The route of `served` then fails, and the page
  // waits for an answer that never comes. A browser idle for five seconds is common in a spec that
  // signs in three browsers in turn. The process stops with its spec, and its connections with it.
  server.keepAliveTimeout = 0;
  server.listen(0, '127.0.0.1', () => {
    const address = server.address();
    console.log(`cloud-worker listening on ${typeof address === 'object' && address !== null ? address.port : ''}`);
  });
  process.on('disconnect', () => process.exit(0));
}
