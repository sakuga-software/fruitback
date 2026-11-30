import { createHmac, randomBytes } from 'node:crypto';
import { BlockList, isIP } from 'node:net';
import type { IssueText, Note } from '@fruitback/shared';
import { AGENT_SESSION_KEPT_DAYS, type AccountStore, type DueDelivery } from './accounts.ts';
import {
  FIRE_ANSWER_MAX_BYTES,
  fireBody,
  openRoutine,
  routineCallOf,
  routineHeaders,
  sessionUrlOf,
} from './claude-routine.ts';
import {
  AGENT_ANSWER_MAX_BYTES,
  CURSOR_AGENTS_URL,
  RUN_KEY_MS,
  agentBody,
  agentIdOf,
  agentPageOf,
  agentUrlOf,
  cursorHeaders,
  newRunKey,
  openCursor,
} from './cursor-agent.ts';
import { resolveRunKey } from './agent-keys.ts';
import { digest } from './session.ts';
import { open, seal } from './secrets.ts';
import { type AttachmentStore, SIGNED_URL_MS, legacyFileOf, signedAttachmentPath } from './attachments.ts';
import { pluginOf } from './trackers/index.ts';
import { issueTextOf } from './destination-settings.ts';
import { isPluginKind } from './trackers/kinds.ts';
import {
  type Http,
  type ReceiverDelivery,
  type TrackerPlugin,
  TrackerKeyForbidden,
  TrackerKeyRefused,
  readTrackerCredential,
  trackerAccess,
} from './trackers/plugin.ts';

/**
 * An address that receives each note of a site (FRU-122).
 *
 * The notes stay in the worker: an address that only receives cannot give them back to draw a pin.
 * So this is no store. A note is kept first, then a row says it must be sent, and a loop sends the
 * rows that are due. The widget is answered when the note is kept, and a receiver that is down costs
 * the reporter nothing.
 *
 * `docs/rest-connector.md` is the contract a receiver is written against. A change to the body, to a
 * header or to the signature is a change of that contract.
 */

/** What the worker keeps for a connector of this kind, sealed: where to send, and what to sign with. */
export type RestTarget = { url: string; secret: string };

export function sealTarget(target: RestTarget, secretsKey: string): string {
  return seal(JSON.stringify(target), secretsKey);
}

/** The target, or `undefined` for a value this key does not open or that is not a target. */
export function openTarget(sealed: string, secretsKey: string): RestTarget | undefined {
  const plain = open(sealed, secretsKey);
  if (plain === undefined) return undefined;

  try {
    const { url, secret } = JSON.parse(plain) as { url?: unknown; secret?: unknown };

    return typeof url === 'string' && typeof secret === 'string' ? { url, secret } : undefined;
  } catch {
    return undefined;
  }
}

/** A secret the worker makes when the person gives none. It is answered once, and never again. */
export function newSecret(): string {
  return `fbs_${randomBytes(32).toString('base64url')}`;
}

export const SECRET_MIN_LENGTH = 16;
const SECRET_MAX_LENGTH = 256;

export function isAcceptableSecret(secret: string): boolean {
  return secret.length >= SECRET_MIN_LENGTH && secret.length <= SECRET_MAX_LENGTH && !/\s/.test(secret);
}

/**
 * The addresses the worker must not call: itself, its host and the private networks around it.
 *
 * WARNING: a workspace chooses where the worker sends, so this is what stops a person from making
 * the worker read a service that only the worker can reach. `100.64.0.0/10` is in the list: it is
 * the range of a mesh network such as Tailscale, which the host of the Cloud is on.
 */
/** The range of a mesh network. `SECURITY.md` names it, and a test holds the two together. */
export const MESH_RANGE = ['100.64.0.0', 10] as const;

const INTERNAL = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  MESH_RANGE,
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const) {
  INTERNAL.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  ['::', 127],
  ['64:ff9b::', 96],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  INTERNAL.addSubnet(network, prefix, 'ipv6');
}

/** Whether an IP address is one of the public internet. An IPv4 address inside an IPv6 one is read as IPv4. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return false;
  if (family === 4) return !INTERNAL.check(address, 'ipv4');

  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  if (mapped !== undefined) return !INTERNAL.check(mapped, 'ipv4');
  // `BlockList` also checks an IPv4 rule against a mapped address written in hexadecimal.
  return !INTERNAL.check(address, 'ipv6');
}

const URL_MAX_LENGTH = 2_048;

/**
 * The address as the worker keeps it, or `undefined` when it must not be called.
 *
 * https only: the body holds a note and the request is signed, not encrypted. No name and password
 * in the address: they would be kept in a label the console shows. An IP address written in the
 * address is checked here, and a name is checked when it is resolved, at each attempt.
 */
export function parseTargetUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > URL_MAX_LENGTH) return undefined;

  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.hostname === '') return undefined;

  const literal = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(literal) !== 0 && !isPublicAddress(literal)) return undefined;
  if (literal === 'localhost' || literal.endsWith('.localhost')) return undefined;

  url.hash = '';

  return url.toString();
}

/** What the console shows for a target: its host, never its path, which can hold a token. */
export function targetLabel(url: string): string {
  return `REST · ${new URL(url).host}`;
}

export const SIGNATURE_HEADER = 'X-Fruitback-Signature';
export const TIMESTAMP_HEADER = 'X-Fruitback-Timestamp';
export const DELIVERY_HEADER = 'X-Fruitback-Delivery';

/**
 * What a worker answers to a request that carries `DELIVERY_HEADER` (FRU-133): `508 Loop Detected`.
 *
 * A connector can name the public address of the worker itself, or another name that points at it.
 * No list of hosts can refuse that, and the header can: only a worker sends it, so a request that
 * arrives with it is a delivery that came back. `deliverDue` gives up at once on this status.
 */
export const LOOP_STATUS = 508;
export const LOOP_ERROR = 'The address is a Fruitback worker: it refuses a delivery, because it would be a loop';

/**
 * `sha256=` and the HMAC-SHA256, in hexadecimal, of the timestamp, a dot and the body.
 *
 * The timestamp is signed with the body so a receiver can refuse an old request: a copy of a request
 * cannot be sent again later with a new time.
 */
export function signature(secret: string, timestamp: number, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

/**
 * The body of a delivery. `version` moves when a field changes meaning or goes: 2 since FRU-378, when
 * the note went from `note` to `note`, in the shape of `fruitback.note` v3.
 */
export const DELIVERY_VERSION = 2;

export type DeliveryBody = {
  version: typeof DELIVERY_VERSION;
  event: 'note.created';
  workspace: string;
  site: { id: string; origin?: string };
  /** What Fruitback calls the note, as its thread shows it. */
  identifier: string;
  /** The note, as the widget built it. */
  note: Note;
  /**
   * The files of the note (FRU-331), as the queue keeps them: an id in transit, a name, a type, a
   * size. Each attempt replaces this list with `SentAttachment`s: see `withSignedFiles`.
   */
  attachments?: KeptAttachment[];
};

/** A file of a note, as the queue of deliveries keeps it. The id is never sent. */
export type KeptAttachment = { id: string; name: string; type: string; size: number };

/**
 * A file of a note, as a delivery sends it (FRU-331): `url` answers the bytes until `expiresAt`, to
 * anybody who has the address, and then never again. The receiver reads it once, and keeps the file.
 */
export type SentAttachment = { name: string; type: string; size: number; url: string; expiresAt: string };

export function deliveryBody(delivery: Omit<DeliveryBody, 'version' | 'event'>): string {
  return JSON.stringify({ version: DELIVERY_VERSION, event: 'note.created', ...delivery } satisfies DeliveryBody);
}

/**
 * How long the worker waits after each failed attempt, in seconds. After the last one it gives up,
 * and the console offers a new attempt. Seven attempts in about a day and a half.
 */
export const RETRY_AFTER_SECONDS = [60, 300, 1_800, 7_200, 21_600, 86_400] as const;

/** A delivery nobody asked to try again is removed after this long. Its body holds a note. */
export const ABANDONED_KEPT_DAYS = 30;

/** `answer`: the body of the answer, read only when the call asked for it (`answerUpTo`). */
export type SendResult = { status: number; answer?: string };
/**
 * Sends one request. It rejects when no answer came: a name that resolves to an internal address, a
 * timeout. `answerUpTo`: read the body of a `2xx`, up to that many bytes (FRU-594, the session of a
 * routine). Absent, the body is never read.
 */
export type Send = (
  url: string,
  headers: Record<string, string>,
  body: string,
  options?: { answerUpTo?: number },
) => Promise<SendResult>;

export type DeliverySeams = {
  accounts: AccountStore;
  secretsKey: string | undefined;
  send: Send;
  /** The files in transit (FRU-331). Absent: a delivery sends no file, and the note goes without. */
  attachments?: AttachmentStore;
  /** The public address of the worker, which the address of a file starts with (`FRUITBACK_PUBLIC_URL`). */
  publicUrl?: string;
  now?: () => number;
  /** How many deliveries one pass attempts. The others wait for the next pass. */
  limit?: number;
  /** What a plugin that receives (FRU-624, Slack) calls its service with. A test hands over its own. */
  http?: Http;
};

/**
 * One pass over the deliveries that are due. Answers how many arrived and how many did not.
 *
 * It never rejects for one delivery: a receiver that is down must not stop the notes of the others.
 * Without the key that opens the targets, nothing is attempted and nothing is counted as a failure:
 * the rows wait for the key.
 */
export async function deliverDue({
  accounts,
  secretsKey,
  send,
  attachments,
  publicUrl,
  now = Date.now,
  limit = 20,
  http,
}: DeliverySeams): Promise<{ delivered: number; failed: number }> {
  let delivered = 0;
  let failed = 0;
  if (secretsKey === undefined) return { delivered, failed };

  /**
   * One call of a Claude Code routine (FRU-594): `POST /fire` with the token, identifiers only, and
   * the session it answers kept for the console. `true` when the routine started.
   */
  const attemptRoutine = async (delivery: DueDelivery, sealed: string): Promise<boolean> => {
    const target = openRoutine(sealed, secretsKey);
    const call = routineCallOf(delivery.body);
    let status: number | undefined;
    let error: string | undefined;
    let answer: string | undefined;
    // A body that names no note is final: each attempt would send the same nothing.
    let final = false;
    if (target === undefined) {
      error = 'The token of this routine could not be opened';
    } else if (call === undefined) {
      error = 'This call names no note';
      final = true;
    } else {
      const mcp = publicUrl === undefined ? undefined : `${publicUrl.replace(/\/+$/, '')}/mcp`;
      try {
        ({ status, answer } = await send(target.url, routineHeaders(target.token), fireBody(call, mcp), {
          answerUpTo: FIRE_ANSWER_MAX_BYTES,
        }));
      } catch (thrown) {
        error = thrown instanceof Error ? thrown.message.slice(0, 200) : 'The request did not finish';
      }
    }

    if (status !== undefined && status >= 200 && status < 300) {
      const url = sessionUrlOf(answer);
      // The session first, then the delivery: a delivery settled first and a session not kept would
      // leave the console with nothing to show of a run that started.
      // WARNING: the routine started. A session that cannot be kept is said in the log only: a throw
      // here would leave the delivery due, and the next pass would start the routine a second time
      // (raised in review).
      if (url !== undefined && call !== undefined) {
        await accounts
          .keepAgentSession(delivery.connectorId, {
            id: delivery.id,
            site: call.site,
            identifiers: call.notes.map((note) => note.identifier),
            url,
            at: now(),
          })
          .catch((failure: unknown) => {
            console.error('[fruitback] the session of a routine that started was not kept', delivery.id, failure);
          });
      } else {
        console.warn('[fruitback] a routine started with no address of a session in its answer', delivery.id);
      }
      await noteRoutine(delivery.connectorId, undefined);
      await accounts.settleDelivery(delivery.id, { delivered: true, at: now() });

      return true;
    }

    // 401 and 403: the token is refused (deleted, or regenerated). It will be refused at each attempt
    // left, so the call is given up now and the connector needs attention, as a key a tracker refuses.
    // 404: the routine or its API trigger is gone, and the connector needs attention too (FRU-627).
    // Each new call of a trigger still tries it once: if that same trigger answers again (the 404 was
    // a passing one of claude.ai), the call starts it and ends the attention. Otherwise the attention
    // stays until the connector is removed: a new trigger has its own Fire URL, so its own connector,
    // and the console says to connect it and disconnect this one. 429 and the others are tried again.
    const refused = status === 401 || status === 403;
    if (refused) {
      error = 'The routine refused its token: generate a new one at claude.ai/code/routines';
      await noteRoutine(delivery.connectorId, 'key-refused');
    } else if (status === 404) {
      error = 'The routine or its API trigger is gone';
      await noteRoutine(delivery.connectorId, 'routine-gone');
    }
    const wait = refused || status === 404 || final ? undefined : RETRY_AFTER_SECONDS[delivery.attempts];
    await accounts.settleDelivery(delivery.id, {
      delivered: false,
      attempts: delivery.attempts,
      at: now(),
      ...(status === undefined ? {} : { status }),
      ...(error === undefined ? {} : { error }),
      ...(wait === undefined ? {} : { nextAt: now() + wait * 1_000 }),
    });

    return false;
  };

  /**
   * One call of a Cursor Cloud Agent (FRU-596): a key for this run, kept as its digest, then
   * `POST /v1/agents` with identifiers only, the repository, and `/mcp` with that key. The page of the
   * agent it answers is kept as the session of a routine is. `true` when the agent started.
   *
   * WARNING: the key of the run is in the body of the request, and nowhere else: not in the queue, not
   * in an error kept on the delivery, not in the log. Only its digest is written.
   */
  const attemptCursor = async (delivery: DueDelivery, sealed: string, workspace: string): Promise<boolean> => {
    // A key that cannot be dropped is dropped by the next pass (`dropRunKeys`: a call given up), or at
    // its hour: the log says it, with the call and never the key (review of #1037).
    const unkept = (): number => {
      console.error('[fruitback] the keys of a Cursor call were not dropped: the next pass drops them', delivery.id);

      return 0;
    };
    const target = openCursor(sealed, secretsKey);
    const call = routineCallOf(delivery.body);
    const mcp = publicUrl === undefined ? undefined : `${publicUrl.replace(/\/+$/, '')}/mcp`;
    const agentId = agentIdOf(delivery.connectorId, delivery.id);
    let status: number | undefined;
    let error: string | undefined;
    let answer: string | undefined;
    let runKeyId: string | undefined;
    // A body that names no note, or a worker that no agent can reach, is final: each attempt would fail.
    let final = false;
    if (target === undefined) {
      error = 'The API key of this Cursor connector could not be opened';
    } else if (call === undefined) {
      error = 'This call names no note';
      final = true;
    } else if (mcp === undefined) {
      error = 'This worker has no public address (FRUITBACK_PUBLIC_URL): an agent could not reach /mcp';
      final = true;
    } else {
      const runKey = newRunKey();
      const id = `run_${randomBytes(16).toString('base64url')}`;
      const kept = await accounts
        .createRunKey({
          id,
          keyHash: await digest(runKey),
          workspaceId: workspace,
          connectorId: delivery.connectorId,
          delivery: delivery.id,
          site: call.site,
          notes: call.notes.map((note) => note.id),
          reply: target.reply,
          createdBy: target.account,
          createdAt: now(),
          expiresAt: now() + RUN_KEY_MS,
        })
        .then(
          () => true,
          () => {
            // Never the error of the database: it may quote what it was asked to write.
            console.error('[fruitback] the key of a Cursor run was not kept', delivery.id);

            return false;
          },
        );
      if (!kept) {
        error = 'The key of this run could not be kept';
      } else if ((await resolveRunKey(accounts, runKey, now())) === undefined) {
        // The key would open nothing: its member left the workspace, or no longer reads the site.
        await accounts.dropRunKey(id).catch(unkept);
        error = 'The person who connected Cursor no longer reads this site: connect Cursor again';
        final = true;
      } else {
        runKeyId = id;
        try {
          ({ status, answer } = await send(
            CURSOR_AGENTS_URL,
            cursorHeaders(target.apiKey),
            agentBody(call, target, { mcp, runKey, agentId }),
            { answerUpTo: AGENT_ANSWER_MAX_BYTES },
          ));
        } catch (thrown) {
          error = thrown instanceof Error ? thrown.message.slice(0, 200) : 'The request did not finish';
        }
      }
    }

    // 409: an attempt before this one started the agent of this `agentId`, and its answer was lost. The
    // run holds the key of that attempt: the key of this one opened nothing, and goes. The keys of the
    // other attempts that had no answer stay to their end: the worker cannot tell which one started it.
    // 2xx: this attempt started the agent, so no attempt before did (Cursor would answer 409): their
    // keys go, and only the key of this run stays.
    const conflict = status === 409;
    if (status !== undefined && ((status >= 200 && status < 300) || conflict)) {
      if (runKeyId !== undefined) {
        await (conflict ? accounts.dropRunKey(runKeyId) : accounts.dropRunKeysOf(delivery.id, runKeyId)).catch(unkept);
      }
      const url = conflict ? agentPageOf(agentId) : agentUrlOf(answer);
      // WARNING: the agent started. As for a routine, a page that cannot be kept is said in the log
      // only: a throw would leave the delivery due, and the next pass would call again.
      if (url !== undefined && call !== undefined) {
        await accounts
          .keepAgentSession(delivery.connectorId, {
            id: delivery.id,
            site: call.site,
            identifiers: call.notes.map((note) => note.identifier),
            url,
            at: now(),
          })
          .catch(() => {
            console.error('[fruitback] the page of a Cursor agent that started was not kept', delivery.id);
          });
      } else {
        console.warn('[fruitback] a Cursor agent started with no address of its page in the answer', delivery.id);
      }
      await noteRoutine(delivery.connectorId, undefined);
      await accounts.settleDelivery(delivery.id, { delivered: true, at: now() });

      return true;
    }

    // A refusal of Cursor (4xx) started no run: its key goes now. 401 and 403 will be refused at each
    // attempt left, and 400 sends the same body each time: the call is given up. 429 and 5xx are tried
    // again, and keep the key until its end: a 503 may have started the run (the documentation says so).
    if (runKeyId !== undefined && status !== undefined && status >= 400 && status < 500) {
      await accounts.dropRunKey(runKeyId).catch(unkept);
    }
    const refused = status === 401 || status === 403 || status === 400;
    if (status === 401) {
      error = 'Cursor refused its API key: make a new one and connect Cursor again';
      await noteRoutine(delivery.connectorId, 'key-refused');
    } else if (status === 403) {
      error = 'The API key of Cursor may not start this agent: its plan, its scope or the repository';
      await noteRoutine(delivery.connectorId, 'key-lacks-access');
    } else if (status === 400) {
      error = 'Cursor refused the request: check the repository and its branch';
    }
    const wait = refused || final ? undefined : RETRY_AFTER_SECONDS[delivery.attempts];
    // A call given up started no agent for Fruitback: the keys of all its attempts go now, those of
    // the attempts that had no answer included (review of #1037).
    if (wait === undefined) await accounts.dropRunKeysOf(delivery.id).catch(unkept);
    await accounts.settleDelivery(delivery.id, {
      delivered: false,
      attempts: delivery.attempts,
      at: now(),
      ...(status === undefined ? {} : { status }),
      ...(error === undefined ? {} : { error }),
      ...(wait === undefined ? {} : { nextAt: now() + wait * 1_000 }),
    });

    return false;
  };

  /** What `/fire` said of the token, on the connector (FRU-102). It never rejects. */
  const noteRoutine = async (
    connector: string,
    trouble: 'key-refused' | 'key-lacks-access' | 'routine-gone' | undefined,
  ): Promise<void> => {
    await accounts.noteConnector(connector, trouble, now()).catch((failure: unknown) => {
      console.error('[fruitback] the state of a connector was not kept', connector, failure);
    });
  };

  /**
   * One attempt of a plugin that receives (FRU-624, Slack): the body of the queue with its files signed
   * for this attempt, handed to the plugin, which says what its service answered.
   */
  const attemptPlugin = async (
    delivery: DueDelivery,
    plugin: TrackerPlugin,
    sealed: string,
    issueText: IssueText | undefined,
  ): Promise<boolean> => {
    const receiver = plugin.receiver as NonNullable<TrackerPlugin['receiver']>;
    let files: string[] = [];
    let answer: Awaited<ReturnType<typeof receiver.deliver>>;
    try {
      // The files are signed apart: a store of files that fails says so in the panel (review of #871).
      const signed = await withSignedFiles(delivery.body, { attachments, publicUrl, secretsKey, now: now() }).catch(
        (error: unknown) => {
          throw new Error(
            `The files of the note could not be signed: ${error instanceof Error ? error.message : String(error)}`,
          );
        },
      );
      files = signed.files;
      // A credential this key does not open is opened by no attempt: the connector needs a new one,
      // and the delivery is given up (review of #871).
      const plain = open(sealed, secretsKey);
      if (plain === undefined || readTrackerCredential(plain) === undefined) {
        throw new TrackerKeyRefused('The credential of this connector could not be opened: connect it again');
      }
      const access = trackerAccess(plugin, delivery.connectorId, sealed, {
        accounts,
        secretsKey,
        client: undefined,
        now,
        ...(http === undefined ? {} : { http }),
      });
      answer = await receiver.deliver(access, JSON.parse(signed.body) as ReceiverDelivery, issueText);
    } catch (thrown) {
      // A credential or a place the service refuses: every attempt left would be refused too.
      let trouble: 'key-refused' | 'key-lacks-access' | undefined;
      if (thrown instanceof TrackerKeyRefused) trouble = 'key-refused';
      else if (thrown instanceof TrackerKeyForbidden) trouble = 'key-lacks-access';
      const refused = trouble !== undefined;
      if (trouble !== undefined) await noteRoutine(delivery.connectorId, trouble);
      answer = {
        ok: false,
        error: thrown instanceof Error ? thrown.message.slice(0, 200) : 'The request did not finish',
        retry: !refused,
      };
    }
    if (answer.ok) {
      await noteRoutine(delivery.connectorId, undefined);
      await accounts.settleDelivery(delivery.id, { delivered: true, at: now() });
      await attachments?.endAt(files, now() + SIGNED_URL_MS).catch((error: unknown) => {
        console.error('[fruitback] the files of a delivery that arrived keep their transit', delivery.id, error);
      });

      return true;
    }
    const scheduled = answer.retry ? RETRY_AFTER_SECONDS[delivery.attempts] : undefined;
    // A service that asks to wait longer than the schedule is waited for (`Retry-After`).
    const wait =
      scheduled === undefined || answer.retryAfterSeconds === undefined
        ? scheduled
        : Math.max(scheduled, answer.retryAfterSeconds);
    await accounts.settleDelivery(delivery.id, {
      delivered: false,
      attempts: delivery.attempts,
      at: now(),
      ...(answer.status === undefined ? {} : { status: answer.status }),
      error: answer.error,
      ...(wait === undefined ? {} : { nextAt: now() + wait * 1_000 }),
    });

    return false;
  };

  /** One attempt. `true` when the note arrived. */
  const attempt = async (delivery: DueDelivery): Promise<boolean> => {
    const kept = await accounts.sealedKey(delivery.connectorId);
    if (kept?.kind === 'claude-routine') return attemptRoutine(delivery, kept.sealed);
    if (kept?.kind === 'cursor-agent') return attemptCursor(delivery, kept.sealed, kept.workspaceId);
    const plugin = kept !== undefined && isPluginKind(kept.kind) ? pluginOf(kept.kind) : undefined;
    if (kept !== undefined && plugin?.receiver !== undefined) {
      // FRU-744: the message follows the template and the boxes the connector keeps at this attempt.
      return attemptPlugin(delivery, plugin, kept.sealed, issueTextOf(kept.settings));
    }
    const target = kept?.kind === 'rest' ? openTarget(kept.sealed, secretsKey) : undefined;

    let status: number | undefined;
    let error: string | undefined;
    let files: string[] = [];
    if (target === undefined) {
      error = 'The address of this connector could not be opened';
    } else {
      const timestamp = Math.floor(now() / 1_000);
      try {
        const signed = await withSignedFiles(delivery.body, { attachments, publicUrl, secretsKey, now: now() });
        files = signed.files;
        status = (
          await send(
            target.url,
            {
              'Content-Type': 'application/json',
              'User-Agent': 'Fruitback',
              [DELIVERY_HEADER]: delivery.id,
              [TIMESTAMP_HEADER]: String(timestamp),
              [SIGNATURE_HEADER]: signature(target.secret, timestamp, signed.body),
            },
            signed.body,
          )
        ).status;
      } catch (thrown) {
        error = thrown instanceof Error ? thrown.message.slice(0, 200) : 'The request did not finish';
      }
    }

    if (status !== undefined && status >= 200 && status < 300) {
      // The note arrived: that is written first, or a store of files that fails would send it again.
      await accounts.settleDelivery(delivery.id, { delivered: true, at: now() });
      // The receiver has the addresses of the files: they answer until the end of their signature,
      // and the files go then. A store that does not answer leaves them to the end of their transit,
      // 7 days at most, and the log says so.
      await attachments?.endAt(files, now() + SIGNED_URL_MS).catch((error: unknown) => {
        console.error('[fruitback] the files of a delivery that arrived keep their transit', delivery.id, error);
      });
      return true;
    }

    // A loop is final (FRU-133): the address will answer the same at each of the attempts that are
    // left. The delivery is given up now, and the console says why.
    const looped = status === LOOP_STATUS;
    if (looped) error = LOOP_ERROR;
    const wait = looped ? undefined : RETRY_AFTER_SECONDS[delivery.attempts];
    await accounts.settleDelivery(delivery.id, {
      delivered: false,
      attempts: delivery.attempts,
      at: now(),
      ...(status === undefined ? {} : { status }),
      ...(error === undefined ? {} : { error }),
      ...(wait === undefined ? {} : { nextAt: now() + wait * 1_000 }),
    });
    return false;
  };

  // WARNING: the attempts of a pass run together. One after the other, a receiver that takes its 10
  // seconds would hold the notes of every other workspace: twenty of them, more than three minutes.
  const arrived = await Promise.all(
    (await accounts.dueDeliveries(now(), limit)).map((delivery) =>
      // An attempt that cannot write its result must not stop the others of the pass.
      attempt(delivery).catch((error: unknown) => {
        console.error('[fruitback] the result of a delivery was not kept', delivery.id, error);

        return false;
      }),
    ),
  );
  delivered = arrived.filter(Boolean).length;
  failed = arrived.length - delivered;

  await accounts.dropAbandonedDeliveries(now() - ABANDONED_KEPT_DAYS * 24 * 60 * 60 * 1_000);
  // FRU-594: the sessions of the routines, shown 30 days on the panel of their connector.
  await accounts.dropAgentSessions(now() - AGENT_SESSION_KEPT_DAYS * 24 * 60 * 60 * 1_000);
  // FRU-596: the keys of the runs of Cursor whose hour ended (a key past its end opens nothing already),
  // and those of the calls given up whose drop failed at their attempt.
  await accounts.dropRunKeys(now()).catch(() => {
    console.error('[fruitback] the keys of the Cursor runs that ended were not dropped');
  });
  // The files whose transit ended, whatever store they wait for (FRU-331). A sweep that fails is
  // tried again at the next pass: a file past its end already reads as absent.
  await attachments?.sweep(now()).catch((error: unknown) => {
    console.error('[fruitback] the files in transit were not swept', error);
  });

  return { delivered, failed };
}

/**
 * The body of one attempt (FRU-331): the files that the queue names, each with an address of short
 * life, signed for this attempt. A file that is gone (its transit ended, or the worker has no store
 * of files, or no public address) is left out, and the note goes without it.
 *
 * The body of the queue holds no address: an attempt a day later signs new ones. `files` is the ids
 * of the files that this body names.
 */
export async function withSignedFiles(
  body: string,
  {
    attachments,
    publicUrl,
    secretsKey,
    now,
  }: { attachments: AttachmentStore | undefined; publicUrl: string | undefined; secretsKey: string; now: number },
): Promise<{ body: string; files: string[] }> {
  let parsed: DeliveryBody;
  try {
    parsed = JSON.parse(body) as DeliveryBody;
  } catch {
    return { body, files: [] };
  }
  // A delivery of before FRU-331 names its picture in its note, not in a list: it carries it while the
  // migration keeps it. **Nothing of a file changes here**: an attempt only reads and signs. The
  // state of a file moves after a `2xx` only (`deliverDue`), and an attempt that fails leaves every
  // file as it was, for the next attempt to sign it again.
  const legacy = parsed.note === undefined ? undefined : legacyFileOf(parsed.note);
  const listed = Array.isArray(parsed.attachments) ? [...parsed.attachments] : [];
  if (listed.length === 0 && legacy === undefined) return { body, files: [] };
  // A note of before sent again after FRU-331 lists its picture already (`legacyAttachment`): it goes
  // once, with one address (FRU-337, raised by every heavy review of #427).
  const alreadyListed = listed.some((kept) => kept.id === legacy);
  if (legacy !== undefined && !alreadyListed && attachments !== undefined && publicUrl !== undefined) {
    const found = await attachments.get(legacy, now);
    if (found !== undefined && found.workspace === parsed.workspace) {
      listed.push({ id: legacy, name: found.name, type: found.type, size: found.content.byteLength });
    }
  }
  if (listed.length === 0) return { body, files: [] };

  const expires = Math.floor((now + SIGNED_URL_MS) / 1_000);
  const sent: SentAttachment[] = [];
  const files: string[] = [];
  for (const kept of listed) {
    if (attachments === undefined || publicUrl === undefined) break;
    const found = await attachments.get(kept.id, now);
    if (found === undefined) continue;
    files.push(found.id);
    sent.push({
      name: found.name,
      type: found.type,
      size: found.content.byteLength,
      url: `${publicUrl.replace(/\/+$/, '')}${signedAttachmentPath(secretsKey, found.id, expires)}`,
      expiresAt: new Date(expires * 1_000).toISOString(),
    });
  }
  const { attachments: _kept, ...rest } = parsed;

  return { body: JSON.stringify(sent.length === 0 ? rest : { ...rest, attachments: sent }), files };
}
