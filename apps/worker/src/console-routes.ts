import type { NoteIssue } from '@fruitback/shared';
import type { DoneNoticeSeams } from './done-notices.ts';
import { json } from './http.ts';
import type { AccountStore } from './accounts.ts';
import { BodyTooLarge } from './bounded-body.ts';
import { authFor } from './auth.ts';
import {
  createWorkspaceWithPlugin,
  handleOrganizationRoutes,
  mailAdminInvitation,
  oneAtATime,
  renameWorkspaceWithPlugin,
} from './auth-organization.ts';
import { AuthUnavailable, handleAuthRoutes, isAuthRoute, sessionOfCookie } from './auth-routes.ts';
import { handleEmailRoutes, isEmailRoute } from './account-emails.ts';
import { handleConsoleApi, placeSiteFor } from './console-api.ts';
import type { PutTextBack } from './console-notes.ts';
import type { ReplyToNote } from './console-replies.ts';
import { SIGN_IN_PROVIDERS } from './console-cors.ts';
import { handleConsoleConnect } from './connect-routes.ts';
import { handleConsoleOAuth, issuerOf } from './oauth.ts';
import type { CorsDecision } from './cors.ts';
import { instanceFactsOf } from './instance-admin.ts';
import { type Kv, KvError } from './kv.ts';
import { handleGithubAppFlow } from './github-app-flow.ts';
import type { GithubApp } from './github-connector.ts';
import { handleLinearOAuth } from './linear-oauth.ts';
import { handleTrackerOAuth } from './trackers/oauth.ts';
import type { NoteIndex } from './notes-index.ts';
import { withoutAddress } from './postgres.ts';
import type { RequestContext, Served } from './request-context.ts';
import { StoreError } from './store.ts';
import {
  connectStoreFor,
  heldNotesFor,
  instanceAdminFor,
  mailerFor,
  noteVersionsFor,
  deletedNotesFor,
  sessionStoreFor,
} from './worker-stores.ts';
import type { HeldNote } from './held-notes.ts';
import { funnelOf } from './analytics.ts';
import type { HeldSent } from './feedback-routes.ts';

/**
 * The routes of the console (FRU-363), out of `app.ts` so that a review reads them in one file: the
 * ways to sign in, the routes of better-auth and of its organization plugin, the way to Linear and
 * back, the approval of an extension, and the API of the console. `app.ts` sends a request here once
 * its origin is the console's, its method is allowed and the limit of its caller let it through.
 */

/** What `app.ts` knows of one request to the console, and the routes of this file do not. */
export type ConsoleSeams = {
  served: Served;
  context: RequestContext;
  /** The accounts of this worker: the console has no route on a worker that keeps none. */
  accounts: AccountStore;
  kv: Kv;
  noteIndex: NoteIndex | undefined;
  /** Who to tell when a note is done (FRU-604). */
  done?: DoneNoticeSeams;
  /** The CORS decision of the console for this request, already allowed. */
  cors: CorsDecision;
  /** The GitHub App of the workspace connectors (FRU-359), when this worker has one. */
  githubApp?: GithubApp;
  /** FRU-653: one note as its page reads it, by the id the widget gave it, or `undefined`. */
  readNote?: (workspace: string, site: string, note: string) => Promise<NoteIssue | undefined>;
  /** FRU-712: writes a reply under a note of a page, by the way of a reply of the widget. */
  replyToNote?: ReplyToNote;
  /** FRU-707: puts a text back on a note of a page, by the way of an edit: `putTextBack`. */
  putTextBack?: PutTextBack;
  /** FRU-704: sends a note of a visitor that a member approved to its place: `sendHeldNote`. */
  sendHeld?: (held: HeldNote) => Promise<HeldSent>;
};

export async function handleConsole(request: Request, pathname: string, seams: ConsoleSeams): Promise<Response> {
  const { served, context, accounts, kv, noteIndex, done, cors, githubApp, readNote, replyToNote, sendHeld } = seams;
  const { putTextBack } = seams;
  const heldNotes = context.heldNotes ?? heldNotesFor(served);
  // FRU-704: the versions of a note, on its page in the console.
  const noteVersions = context.noteVersions ?? noteVersionsFor(served);
  // FRU-704: a note its visitor deleted, on its page in the console, and its restore.
  const deletedNotes = context.deletedNotes ?? deletedNotesFor(served);
  const sessions = context.sessionStore ?? sessionStoreFor(served);
  if (sessions === undefined || served.identitySecret === undefined)
    return json(404, { error: 'not-found' }, cors.headers);
  // better-auth, when it is on (FRU-147): the instance of the process, built at boot.
  const auth = context.auth ?? authFor(served);
  const mailer = context.mailer ?? mailerFor(served);

  try {
    // Which ways the routes of better-auth offer (FRU-135, FRU-147): the console asks before it
    // draws a button. `betterAuth` is absent when it is off: then nobody signs in to the console.
    // The two booleans of the path of before are gone with it (FRU-150).
    if (pathname === SIGN_IN_PROVIDERS && request.method === 'GET') {
      return json(
        200,
        auth === undefined
          ? {}
          : {
              betterAuth: {
                email: mailer !== undefined,
                github: served.authGithub !== undefined,
                google: served.google !== undefined,
              },
            },
        cors.headers,
      );
    }

    // The routes of better-auth, and the worker's own beside them (FRU-147). A worker that has it
    // off answers `404` there, as before.
    if (isAuthRoute(pathname) || isEmailRoute(pathname)) {
      if (auth === undefined || served.consoleUrl === undefined) return json(404, { error: 'not-found' }, cors.headers);
      try {
        const routes = {
          auth,
          accounts,
          mailer,
          kv,
          consoleUrl: served.consoleUrl,
          clientIp: context.clientIp,
          trackIp: served.authTrackIp,
          sessions,
        };
        // The routes of the organization plugin first, each under its rule (FRU-149). A path of the
        // plugin that has none answers `404` there, and never reaches the list below.
        // The addresses of the account (FRU-450), beside its ways to sign in.
        if (isEmailRoute(pathname)) return await handleEmailRoutes(request, pathname, routes, cors.headers);
        const answer =
          (await handleOrganizationRoutes(request, pathname, routes, cors.headers)) ??
          (await handleAuthRoutes(request, pathname, routes, cors.headers));
        if (answer !== undefined) return answer;
      } catch (error) {
        // A `Kv` that stopped is not better-auth: it is answered above, as the limiter's outage. A
        // body over the cap is answered below, as on every route of the console.
        if (error instanceof StoreError || error instanceof KvError || error instanceof BodyTooLarge) throw error;
        // better-auth rejects, and does not answer, on a schema that is not the one it expects, or
        // a database that does not answer (FRU-144). Said in the log, with no address and no token.
        const said = error instanceof Error ? error.message : String(error);
        console.error(
          `[fruitback] better-auth did not answer: ${served.databaseUrl === undefined ? said : withoutAddress(said, served.databaseUrl)}`,
        );

        return json(502, { error: 'auth-unavailable' }, cors.headers);
      }
    }

    // The way to Linear and back, for a workspace that connects it (FRU-134). Navigations too.
    if (
      served.linearOAuth !== undefined &&
      served.publicUrl !== undefined &&
      served.consoleUrl !== undefined &&
      served.secretsKey !== undefined
    ) {
      const viaLinear = await handleLinearOAuth(request, pathname, {
        oauth: served.linearOAuth,
        publicUrl: served.publicUrl,
        consoleUrl: served.consoleUrl,
        accounts,
        kv,
        secretsKey: served.secretsKey,
        // FRU-753: a connection that the setup started becomes the destination of its site.
        placeSite: placeSiteFor({ accounts, secretsKey: served.secretsKey, linearOAuth: served.linearOAuth }),
      });
      if (viaLinear !== undefined) return viaLinear;
    }

    // The way to the service of a plugin and back (FRU-621). Navigations too.
    if (
      served.trackerApps !== undefined &&
      served.publicUrl !== undefined &&
      served.consoleUrl !== undefined &&
      served.secretsKey !== undefined
    ) {
      const viaPlugin = await handleTrackerOAuth(request, pathname, {
        apps: served.trackerApps,
        publicUrl: served.publicUrl,
        consoleUrl: served.consoleUrl,
        accounts,
        kv,
        secretsKey: served.secretsKey,
        ...(context.trackerHttp === undefined ? {} : { http: context.trackerHttp }),
      });
      if (viaPlugin !== undefined) return viaPlugin;
    }

    // The installation of the GitHub App on a workspace (FRU-360). Navigations too.
    if (
      githubApp !== undefined &&
      served.publicUrl !== undefined &&
      served.consoleUrl !== undefined &&
      served.secretsKey !== undefined
    ) {
      const viaGithub = await handleGithubAppFlow(request, pathname, {
        app: githubApp,
        publicUrl: served.publicUrl,
        consoleUrl: served.consoleUrl,
        accounts,
        kv,
        secretsKey: served.secretsKey,
        // FRU-753: an installation that the setup started becomes the destination of its site.
        placeSite: placeSiteFor({ accounts, secretsKey: served.secretsKey, githubApp }),
      });
      if (viaGithub !== undefined) return viaGithub;
    }

    // The extension asks, the console approves (FRU-238): a request, and the browsers of the account.
    const connect = context.connectStore ?? connectStoreFor(served);
    if (auth !== undefined && served.consoleUrl !== undefined && connect !== undefined) {
      const connected = await handleConsoleConnect(
        request,
        pathname,
        {
          connect,
          accounts,
          cookieSession: async (each: Request) => (await sessionOfCookie(auth, each))?.userId,
          consoleUrl: served.consoleUrl,
        },
        cors.headers,
      );
      if (connected !== undefined) return connected;
    }

    // A person approves a client of OAuth (FRU-467): the request it made, and the two answers.
    const issuer = issuerOf(served.publicUrl);
    if (auth !== undefined && served.consoleUrl !== undefined && issuer !== undefined) {
      const consented = await handleConsoleOAuth(
        request,
        pathname,
        {
          accounts,
          kv,
          issuer,
          consoleUrl: served.consoleUrl,
          cookieSession: async (each: Request) => (await sessionOfCookie(auth, each))?.userId,
        },
        cors.headers,
      );
      if (consented !== undefined) return consented;
    }

    const answer = await handleConsoleApi(
      request,
      pathname,
      {
        accounts,
        sessions,
        // FRU-755: the steps of the funnel, on the Cloud with a key only.
        funnel: funnelOf(context, served, accounts),
        ...(served.secretsKey === undefined ? {} : { secretsKey: served.secretsKey }),
        kv,
        tasks: served.tasks,
        ...(readNote === undefined ? {} : { readNote }),
        ...(replyToNote === undefined ? {} : { replyToNote }),
        ...(putTextBack === undefined ? {} : { putTextBack }),
        ...(noteIndex === undefined ? {} : { noteIndex }),
        // FRU-704: the queue « To approve ».
        ...(heldNotes === undefined ? {} : { heldNotes }),
        ...(sendHeld === undefined ? {} : { sendHeld }),
        ...(noteVersions === undefined ? {} : { noteVersions }),
        ...(deletedNotes === undefined ? {} : { deletedNotes }),
        ...(done === undefined ? {} : { done }),
        // FRU-705: « A confirmed e-mail » takes a worker that sends the link and signs it.
        confirmsEmail: done?.mailer !== undefined && served.authSecret !== undefined,
        ...(served.linearOAuth === undefined ? {} : { linearOAuth: served.linearOAuth }),
        ...(githubApp === undefined ? {} : { githubApp }),
        ...(served.trackerApps === undefined ? {} : { trackerApps: served.trackerApps }),
        ...(context.trackerHttp === undefined ? {} : { trackerHttp: context.trackerHttp }),
        ...(served.publicUrl === undefined ? {} : { publicUrl: served.publicUrl }),
        ...(context.resolveTxt === undefined ? {} : { resolveTxt: context.resolveTxt }),
        // The administrator of the instance (FRU-261): the database of the accounts, and this configuration.
        instance: {
          reads: context.instanceAdmin ?? instanceAdminFor(served),
          facts: instanceFactsOf(served, { auth: auth !== undefined, email: mailer !== undefined }),
          ...(context.latestRelease === undefined ? {} : { latestRelease: context.latestRelease }),
          // The writes in a workspace (FRU-283): one at a time with the plugin, and the message of
          // an invitation as a member's, when this worker sends mail.
          writes: {
            oneAtATime,
            ...(mailer === undefined || served.consoleUrl === undefined
              ? {}
              : {
                  mailInvitation: (invitation) =>
                    mailAdminInvitation({ kv, mailer, consoleUrl: served.consoleUrl as string, accounts }, invitation),
                }),
          },
        },
        // Who calls is the person of the cookie of better-auth (FRU-147), and nobody without it.
        ...(auth === undefined || served.consoleUrl === undefined
          ? {}
          : {
              cookieSession: async (each: Request) => (await sessionOfCookie(auth, each))?.userId,
              consoleUrl: served.consoleUrl,
              // A workspace is made by the organization plugin for somebody of the cookie (FRU-149).
              createWorkspace: async (each: Request, name: string, slug: string) =>
                createWorkspaceWithPlugin(await auth, each.headers, name, slug),
              // And renamed by it (FRU-236).
              renameWorkspace: async (each: Request, workspace: string, name: string) =>
                renameWorkspaceWithPlugin(await auth, each.headers, workspace, name),
            }),
      },
      cors.headers,
    );

    return answer ?? json(404, { error: 'not-found' }, cors.headers);
  } catch (error) {
    if (error instanceof StoreError) return json(502, { error: 'store-unavailable' }, cors.headers);
    // `readJsonObject` of `bounded-body.ts` throws it, wherever a route reads its body (FRU-506).
    if (error instanceof BodyTooLarge)
      return json(413, { error: 'payload-too-large', maxBytes: error.maxBytes }, cors.headers);
    // The cookie of a call of the console is read by better-auth (FRU-147): the same answer as on
    // its own routes when it does not answer.
    if (error instanceof AuthUnavailable) {
      console.error(
        `[fruitback] better-auth did not answer: ${served.databaseUrl === undefined ? error.message : withoutAddress(error.message, served.databaseUrl)}`,
      );

      return json(502, { error: 'auth-unavailable' }, cors.headers);
    }
    throw error;
  }
}
