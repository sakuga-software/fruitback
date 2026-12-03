import { type IncomingMessage, type Server, type ServerResponse, createServer } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  announceFirstAdmin,
  handleRequest,
  kvFor,
  storeFor,
  deliverPending,
  recheckPending,
  sweepDoneNotices,
  sweepHeldNotes,
  sweepDeletedNotes,
  sweepDemoNotes,
} from './app.ts';
import { systemResolver } from './domain-proof.ts';
import { announceAuth } from './auth.ts';
import type { NoteStore } from './store.ts';
import { readExposureNotice } from './clients.ts';
import { DEFAULT_HOST, DEFAULT_TRUSTED_PROXY_HOPS, type WorkerEnv, hasAccounts, readConfig, readPort } from './env.ts';
import { fakeLinearDeprecationNotice, fakeLinearIgnoredReason } from './store-config.ts';
import { isDevOnlyProvider } from './stores.ts';
import { resolveClientIp } from './rate-limit.ts';
import { type Kv, processKv } from './kv.ts';
import { type Release, githubReleaseCheck } from './release.ts';
import { createSender } from './rest-send.ts';
import { funnelNotice } from './analytics.ts';
import { DEMO_SWEEP_MS } from './demo-site.ts';

/** How often the worker looks for a delivery that is due. A first attempt waits this long at most. */
export const DELIVERY_PASS_MS = 15_000;

/** How often the addresses of the notes that were never done are looked for (FRU-604): each hour. */
export const DONE_SWEEP_MS = 3_600_000;

/** How often the worker looks for a domain to ask the DNS about again (FRU-103). */
export const DOMAIN_PASS_MS = 10 * 60_000;

/**
 * Node entry point: adapts `node:http` onto the web-standard handler in `app.ts`.
 *
 * Deployed as a container (Dokploy → Docker on a VPS), so two things matter here that do not matter
 * in a dev script: the process must listen on every interface, and it must shut down on SIGTERM
 * without dropping in-flight requests.
 */

/** How long to let in-flight requests finish before giving up on a graceful stop. */
const SHUTDOWN_GRACE_MS = 10_000;

export function createFruitbackServer(env: WorkerEnv, provided?: NoteStore): Server {
  const config = readConfig(env);
  // A misconfigured service still answers /health and the 500 diagnostic, so it still needs a hop
  // count to key the limiter with.
  const trustedProxyHops = config.ok ? config.config.trustedProxyHops : DEFAULT_TRUSTED_PROXY_HOPS;
  /**
   * Built here, once, and handed to every request (FRU-29).
   *
   * `app.ts` would build one per call otherwise. That is free for Linear and the in-memory store,
   * which are stateless closures, and would open a pool of PostgreSQL connections per request for
   * the store `postgres`. A misconfigured process has no store: it only answers `/health` and the
   * diagnostic.
   */
  const store = provided ?? (config.ok ? storeFor(config.config) : undefined);
  // One per process, like the store. The handler falls back to this same instance.
  const kv = config.ok ? kvFor(config.config) : processKv();
  // One per process: it keeps the answer of GitHub for a day (FRU-520).
  const latestRelease = config.ok && config.config.updateCheck ? githubReleaseCheck() : undefined;

  return createServer((incoming, response) => {
    void respond(incoming, response, env, trustedProxyHops, store, kv, latestRelease);
  });
}

async function respond(
  incoming: IncomingMessage,
  response: ServerResponse,
  env: WorkerEnv,
  trustedProxyHops: number,
  store: NoteStore | undefined,
  kv: Kv | undefined,
  latestRelease: (() => Promise<Release | undefined>) | undefined,
): Promise<void> {
  try {
    const request = toWebRequest(incoming);
    const clientIp = resolveClientIp(
      incoming.headers['x-forwarded-for'] as string | undefined,
      incoming.socket.remoteAddress,
      trustedProxyHops,
    );

    const result = await handleRequest(request, env, {
      clientIp,
      store,
      kv,
      ...(latestRelease === undefined ? {} : { latestRelease }),
    });
    await writeWebResponse(result, response);
  } catch (error) {
    // Never leak an internal message to a client site; the details belong in the container logs.
    console.error('[fruitback] request failed', error);

    if (!response.headersSent) {
      response.writeHead(500, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify({ error: 'internal' }));
      return;
    }

    response.destroy();
  }
}

function toWebRequest(incoming: IncomingMessage): Request {
  // The proxy terminates TLS, so the scheme here is always http; only the path and host matter.
  const url = new URL(incoming.url ?? '/', `http://${incoming.headers.host ?? 'localhost'}`);
  const method = incoming.method ?? 'GET';
  const hasBody = method !== 'GET' && method !== 'HEAD';

  return new Request(url, {
    method,
    headers: toWebHeaders(incoming),
    // Streamed, not buffered: `app.ts` aborts an oversized upload mid-flight, and that only works
    // if the body is still a stream by the time it gets there.
    body: hasBody ? (Readable.toWeb(incoming) as ReadableStream<Uint8Array>) : null,
    duplex: 'half',
  } as RequestInit);
}

function toWebHeaders(incoming: IncomingMessage): Headers {
  const headers = new Headers();

  for (const [name, value] of Object.entries(incoming.headers)) {
    if (value === undefined) continue;

    // Node collapses most repeated headers, except a few it hands back as an array.
    for (const entry of Array.isArray(value) ? value : [value]) headers.append(name, entry);
  }

  return headers;
}

async function writeWebResponse(result: Response, response: ServerResponse): Promise<void> {
  result.headers.forEach((value, name) => response.setHeader(name, value));
  response.writeHead(result.status);

  if (result.body === null) {
    response.end();
    return;
  }

  await pipeline(Readable.fromWeb(result.body as Parameters<typeof Readable.fromWeb>[0]), response);
}

export function startServer(env: WorkerEnv = process.env): Server {
  const config = readConfig(env);
  const port = readPort(env);
  const host = env.HOST || DEFAULT_HOST;
  // Constructed here and handed to the server, so the boot log names the very object serving
  // requests rather than a second one built to be described. One store per process, once.
  const store = config.ok ? storeFor(config.config) : undefined;
  const server = createFruitbackServer(env, store);

  // The reason comes from the env rather than being spelled here, because the flag can lose two
  // ways and this line used to claim it was always production. An explicit FRUITBACK_STORE=memory is
  // refused at boot instead of ignored — see `readStoreConfig`.
  const flagIgnored = fakeLinearIgnoredReason(env);
  if (flagIgnored !== undefined) {
    console.error(`[fruitback] FRUITBACK_FAKE_LINEAR ignored: ${flagIgnored}`);
  }

  // The other half, and the one an operator with something to migrate actually hears (FRU-54):
  // warning only when the flag *loses* reaches everybody except the deployments still relying on it.
  // A warning rather than an error, because nothing is wrong here — the flag worked. The two are
  // mutually exclusive by construction, so this never doubles the line above.
  const flagDeprecated = fakeLinearDeprecationNotice(env);
  if (flagDeprecated !== undefined) {
    console.warn(`[fruitback] FRUITBACK_FAKE_LINEAR is deprecated: ${flagDeprecated}`);
  }

  // FRU-122: the notes that wait for an address a workspace connected. One pass at a time: a slow
  // receiver must not start a second pass over the same rows. One container, so one loop.
  if (config.ok && hasAccounts(config.config)) {
    const send = createSender();
    let passing = false;
    const pass = setInterval(() => {
      if (passing) return;
      passing = true;
      void deliverPending(env, send)
        .catch((error: unknown) => console.error('[fruitback] a pass over the deliveries did not finish', error))
        .finally(() => (passing = false));
    }, DELIVERY_PASS_MS);
    // The loop must not keep the process open after the server closed.
    pass.unref();
    server.on('close', () => clearInterval(pass));

    // FRU-103: the proofs of the domains, asked again. The same one pass at a time.
    let checking = false;
    const check = setInterval(() => {
      if (checking) return;
      checking = true;
      void recheckPending(env, systemResolver)
        .catch((error: unknown) => console.error('[fruitback] a pass over the domains did not finish', error))
        .finally(() => (checking = false));
    }, DOMAIN_PASS_MS);
    check.unref();
    server.on('close', () => clearInterval(check));

    // FRU-604: the address of a visitor goes when its time runs out, even if no read comes. The same
    // one pass at a time as the two loops above.
    let sweeping = false;
    const sweep = setInterval(() => {
      if (sweeping) return;
      sweeping = true;
      // FRU-704: and the notes of visitors that waited 30 days for a member.
      void Promise.all([
        sweepDoneNotices(env).catch((error: unknown) =>
          console.error('[fruitback] a pass over the addresses of the notes done did not finish', error),
        ),
        sweepHeldNotes(env).catch((error: unknown) =>
          console.error('[fruitback] a pass over the notes that wait for a member did not finish', error),
        ),
        // FRU-704: and the notes their visitors deleted, once the days of their site ran out.
        sweepDeletedNotes(env).catch((error: unknown) =>
          console.error('[fruitback] a pass over the notes their visitors deleted did not finish', error),
        ),
      ]).finally(() => (sweeping = false));
    }, DONE_SWEEP_MS);
    sweep.unref();
    server.on('close', () => clearInterval(sweep));

    // FRU-645: the notes of the demo site of the landing go one hour after they are written. A pass
    // every five minutes, so a note lives an hour and five minutes at most. Nothing on a worker that
    // names no demo site.
    if (config.config.demoSite !== undefined) {
      let clearing = false;
      const demo = setInterval(() => {
        if (clearing) return;
        clearing = true;
        void sweepDemoNotes(env)
          .catch((error: unknown) =>
            console.error('[fruitback] a pass over the notes of the demo site did not finish', error),
          )
          .finally(() => (clearing = false));
      }, DEMO_SWEEP_MS);
      demo.unref();
      server.on('close', () => clearInterval(demo));
    }
  }

  // FRU-144: better-auth is built here when it is on, before its first request. See `announceAuth`.
  if (config.ok) void announceAuth(config.config);

  server.listen(port, host, () => {
    if (config.ok) {
      // Never log the API key. Everything else is worth having in `docker logs` on day one.
      console.log(
        // The store's name rather than a team id (FRU-29): "which store is this process on" is the
        // thing an operator cannot tell from their own env, and naming a team here was the last
        // place the worker's own logging assumed one.
        `[fruitback] listening on ${host}:${port} · store ${store?.name ?? 'none'} · ` +
          `origins ${config.config.allowedOrigins.join(', ')} · trusted proxy hops ${config.config.trustedProxyHops}`,
      );
      // Asked of the registry rather than of a provider name spelled here, so a second dev-only
      // store (a fixture, a demo) warns without this line having to hear about it.
      if (isDevOnlyProvider(config.config.store.provider)) {
        console.warn(
          `[fruitback] store ${config.config.store.provider} is dev-only: nothing is written to a ` +
            'workspace, and it all dies with this process',
        );
      }

      // `public` stays the default so an upgrade never blanks a working deployment — but an operator
      // should not have to infer their exposure from a field they did not write (FRU-40). Named
      // here, where only they can see it; `/health` carries a count and no ids.
      const exposure = readExposureNotice({
        read: config.config.read,
        clients: config.config.clients,
        accounts: hasAccounts(config.config),
      });
      if (exposure !== undefined) console.warn(exposure);

      // FRU-755: a key of the funnel on a worker that is not the Cloud sends nothing, and says so.
      const funnel = funnelNotice(config.config);
      if (funnel !== undefined) console.warn(funnel);

      // FRU-645: an operator who named a demo site reads which one, and what it does to its notes.
      if (config.config.demoSite !== undefined) {
        console.log(
          `[fruitback] demo site ${config.config.demoSite}: its notes go one hour after they are written, ` +
            'and a reader sees only the notes of their own browser',
        );
      }

      // FRU-221: after the lines above, so the link is the last thing a person reads in `docker logs`.
      void announceFirstAdmin(config.config);
    } else {
      // Loud, but still serving: /health reports 503 with the same list, so the platform can see it.
      console.error(`[fruitback] misconfigured, missing: ${config.missing.join(', ')} — /health will report 503`);
    }
  });

  installGracefulShutdown(server);

  return server;
}

function installGracefulShutdown(server: Server): void {
  let stopping = false;

  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;

    console.log(`[fruitback] ${signal} received, draining`);
    server.close(() => process.exit(0));

    // Docker waits 10s before SIGKILL; beat it so the exit is ours and the logs say why.
    setTimeout(() => {
      console.error('[fruitback] grace period elapsed, exiting with connections open');
      process.exit(1);
    }, SHUTDOWN_GRACE_MS).unref();
  };

  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
}
