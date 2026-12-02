import { randomUUID } from 'node:crypto';
import { consentHolds } from '@fruitback/shared';
import type { PostHogSettings, WorkerConfig } from './env.ts';
import { json } from './http.ts';
import type { Channel } from './notes-index.ts';
import { isCloudWorker } from './pair-page.ts';

/**
 * The funnel of Fruitback Cloud (FRU-755): the steps of the server, sent to PostHog.
 *
 * Decided by Mathieu on 2026-11-28, written in `docs/decisions/onboarding.md`, « The funnel, on the
 * Cloud only ». The rules, in short:
 *
 * - **On the Cloud only.** A step is sent when `FRUITBACK_POSTHOG_KEY` is set **and** the host of
 *   `FRUITBACK_PUBLIC_URL` is the host of the Cloud (`isCloudWorker`). A self-hosted worker with a key
 *   sends nothing, and the boot says so (`funnelNotice`).
 * - **The identity is the consent of the person.** With `granted` on the account, given less than
 *   `CONSENT_DAYS` (180) days ago, `distinct_id` is the account id and the workspace is a group
 *   (FRU-772: the console asks again after those days, so an older answer is none). Otherwise a random
 *   id used once, and `$process_person_profile: false`: no account id, no workspace id. A step of a
 *   site (a visitor caused it) takes the consent of the owner of its workspace.
 * - **Never** an e-mail, a name, the text of a note, an address of a page, or anything of a visitor.
 *   The properties are the step and its kind, and nothing else.
 * - **A send never slows a request and never fails one.** `step` returns at once; the send runs
 *   after, with a timeout of 2 s. A failure is one line in the log. Nothing is queued or sent again.
 */

/** How long a send to PostHog may take. Past it, the send is dropped and said in the log. */
export const SEND_TIMEOUT_MS = 2_000;

/** The consent a person gave the funnel (FRU-755). No value: they did not answer, or withdrew it. */
export const ANALYTICS_CONSENTS = ['granted', 'denied'] as const;
export type AnalyticsConsent = (typeof ANALYTICS_CONSENTS)[number];

/** How an account was made: the provider of its first sign-in. */
export type SignUpProvider = 'email' | 'google' | 'github';

/** One step of the funnel the worker sees. The field beside `event` is its one property. */
export type FunnelStep =
  | { event: 'account_created'; account: string; provider: SignUpProvider }
  | { event: 'workspace_created'; account: string; workspace: string }
  | { event: 'site_added'; account: string; workspace: string; from: 'console' | 'extension' }
  | { event: 'widget_first_seen'; workspace: string; way: Channel }
  | { event: 'first_note'; workspace: string; channel: Channel };

/** What the funnel reads of the accounts to know who consented, and when (ms). */
export type ConsentReads = {
  /** The consent written on an account and when it was given, or `undefined`. */
  analyticsAnswerOf(account: string): Promise<{ consent: AnalyticsConsent; at?: number } | undefined>;
  /** The owner of a workspace, their consent and when, or `undefined` for a workspace with no owner. */
  ownerConsentOf(workspace: string): Promise<{ account: string; consent?: AnalyticsConsent; at?: number } | undefined>;
};

export type Funnel = {
  /** Where it sends: the key and the host, for `GET /analytics`. Absent: the funnel sends nothing. */
  target?: { key: string; host: string };
  /** Sends one step, after the answer. It never waits and never throws. */
  step(step: FunnelStep): void;
  /** Deletes an account in PostHog, with its events, when the personal key is set. Never throws. */
  forget(account: string): void;
  /** Resolves when every send started so far is over: for a test. */
  settled(): Promise<void>;
};

/** The funnel of a worker that sends nothing: no key, or not the Cloud. */
export const FUNNEL_OFF: Funnel = {
  step() {},
  forget() {},
  async settled() {},
};

/** Where the funnel sends, or `undefined` when it is off: no key, or a worker that is not the Cloud. */
export function funnelOn(config: Pick<WorkerConfig, 'posthog' | 'publicUrl'>): PostHogSettings | undefined {
  return isCloudWorker(config.publicUrl) ? config.posthog : undefined;
}

/** The line of the boot about the funnel, or `undefined` when no key is set. Never the key. */
export function funnelNotice(config: Pick<WorkerConfig, 'posthog' | 'publicUrl'>): string | undefined {
  if (config.posthog === undefined) return undefined;
  const on = funnelOn(config);

  return on === undefined
    ? '[fruitback] FRUITBACK_POSTHOG_KEY is set, and this worker is not Fruitback Cloud: the funnel sends nothing'
    : `[fruitback] the funnel sends its steps to ${on.host}`;
}

/** The route the browser reads the key of PostHog from (FRU-755). */
export const ANALYTICS_PATH = '/analytics';

/**
 * `GET /analytics` (FRU-755): what the browser needs to load PostHog after its consent, the key and
 * the host. On the Cloud only: elsewhere `404`, so no build of the console or of the landing carries
 * a key, and a self-hosted console draws no banner. The key of a project of PostHog is public.
 */
export function analyticsAnswer(request: Request, funnel: Funnel, headers: Record<string, string>): Response {
  if (request.method !== 'GET') return json(405, { error: 'method-not-allowed' }, headers);
  const target = funnel.target;
  if (target === undefined) return json(404, { error: 'not-found' }, headers);

  // The key and the host, and never the personal key.
  return json(200, { key: target.key, host: target.host }, headers);
}

/**
 * The host of the API of PostHog for a host of its events: `eu.i.posthog.com` takes its events, and
 * `eu.posthog.com` its API. Another host (a proxy) is asked as it is.
 */
export function apiHostOf(host: string): string {
  const url = new URL(host);
  const region = /^([a-z]+)\.i\.posthog\.com$/.exec(url.hostname);
  if (region !== null) url.hostname = `${region[1]}.posthog.com`;

  return url.origin;
}

/** The one property of a step: its kind, and nothing that names anything. */
function propertiesOf(step: FunnelStep): Record<string, string> {
  switch (step.event) {
    case 'account_created':
      return { provider: step.provider };
    case 'workspace_created':
      return {};
    case 'site_added':
      return { from: step.from };
    case 'widget_first_seen':
      return { way: step.way };
    case 'first_note':
      return { channel: step.channel };
  }
}

function reasonOf(error: unknown): string {
  if (error instanceof Error && error.name === 'TimeoutError') return `no answer in ${SEND_TIMEOUT_MS} ms`;

  return error instanceof Error ? error.message : String(error);
}

export type FunnelSeams = {
  accounts: ConsentReads;
  /** What sends to PostHog. A test hands over a `fetch` to its own server. Absent: `fetch`. */
  http?: typeof fetch;
  log?: Pick<Console, 'error'>;
  now?: () => number;
};

/** The funnel of a worker. `settings` absent (see `funnelOn`): the funnel that sends nothing. */
export function createFunnel(settings: PostHogSettings | undefined, seams: FunnelSeams): Funnel {
  if (settings === undefined) return FUNNEL_OFF;
  const http = seams.http ?? fetch;
  const log = seams.log ?? console;
  const now = seams.now ?? Date.now;
  const pending = new Set<Promise<void>>();

  /** Runs `work` after this call returns, and says a failure in one line. */
  const later = (what: string, work: () => Promise<void>): void => {
    const running: Promise<void> = Promise.resolve()
      .then(work)
      .catch((error: unknown) => log.error(`[fruitback] the funnel did not send ${what}: ${reasonOf(error)}`))
      .finally(() => pending.delete(running));
    pending.add(running);
  };

  const send = async (url: string, init: RequestInit): Promise<void> => {
    const answer = await http(url, { ...init, signal: AbortSignal.timeout(SEND_TIMEOUT_MS) });
    // The body is not read: it says nothing the worker acts on.
    await answer.body?.cancel();
    if (!answer.ok) throw new Error(`PostHog answered ${answer.status}`);
  };

  /**
   * Who a step names: the account that consented less than `CONSENT_DAYS` days ago, or nobody
   * (FRU-772). A consent with no date names nobody: its age is not known.
   */
  const identityOf = async (step: FunnelStep): Promise<{ distinctId: string; more: Record<string, unknown> }> => {
    const who =
      'account' in step
        ? { account: step.account, ...(await seams.accounts.analyticsAnswerOf(step.account)) }
        : await seams.accounts.ownerConsentOf(step.workspace);
    if (who?.consent === 'granted' && who.at !== undefined && consentHolds(who.at, now())) {
      return {
        distinctId: who.account,
        more: 'workspace' in step ? { $groups: { workspace: step.workspace } } : {},
      };
    }

    // Used once, and no profile: PostHog counts the step, and links it to nothing.
    return { distinctId: randomUUID(), more: { $process_person_profile: false } };
  };

  return {
    target: { key: settings.key, host: settings.host },

    step(step) {
      later(step.event, async () => {
        const { distinctId, more } = await identityOf(step);
        await send(`${settings.host}/i/v0/e/`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            api_key: settings.key,
            event: step.event,
            distinct_id: distinctId,
            timestamp: new Date(now()).toISOString(),
            properties: {
              ...propertiesOf(step),
              ...more,
              $lib: 'fruitback-worker',
              // The address PostHog sees is the worker's: it places nobody.
              $geoip_disable: true,
            },
          }),
        });
      });
    },

    forget(account) {
      const deletion = settings.deletion;
      if (deletion === undefined) return;
      later('the deletion of an account', () =>
        send(`${apiHostOf(settings.host)}/api/projects/${deletion.project}/persons/bulk_delete/`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${deletion.key}` },
          body: JSON.stringify({ distinct_ids: [account], delete_events: true }),
        }),
      );
    },

    async settled() {
      while (pending.size > 0) await Promise.all([...pending]);
    },
  };
}

/**
 * The funnel of one request: the one the transport handed over, or the one of the configuration,
 * which is off without a key, away from the Cloud, or on a worker with no accounts.
 */
export function funnelOf(
  context: { funnel?: Funnel },
  config: Pick<WorkerConfig, 'posthog' | 'publicUrl'>,
  accounts: ConsentReads | undefined,
): Funnel {
  if (context.funnel !== undefined) return context.funnel;

  return accounts === undefined ? FUNNEL_OFF : createFunnel(funnelOn(config), { accounts });
}

/** Whether a value is a consent the console may write. */
export function readAnalyticsConsent(value: unknown): AnalyticsConsent | undefined {
  return typeof value === 'string' && (ANALYTICS_CONSENTS as readonly string[]).includes(value)
    ? (value as AnalyticsConsent)
    : undefined;
}
