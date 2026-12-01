import {
  type IncomingMessage,
  type Server,
  type ServerResponse,
  createServer,
  request as httpRequest,
} from 'node:http';
import type { request as httpsRequest } from 'node:https';
import type { AddressInfo } from 'node:net';
import { CURSOR_ORIGIN } from './cursor-agent.ts';
import type { Send } from './rest-connector.ts';
import { createSender } from './rest-send.ts';

/**
 * A local `POST /v1/agents` of the Cursor Cloud Agents API v1, as its documentation describes it on
 * 2026-11-30 (cursor.com/docs/cloud-agent/api/endpoints, served at docs.grok.com: « public beta,
 * APIs may change before general availability »). No test calls api.cursor.com: a call starts an
 * agent on somebody's account, and bills it.
 *
 * - Basic (the key as the name, no password: every example of the page) or Bearer. Another key: `401`
 *   `unauthorized`.
 * - `prompt.text` is required; `repos[]` items need `url`, `startingRef` is optional; `name` is 100
 *   characters at most; `mcpServers` is 50 at most, each with a unique `name`, a remote one with `url`
 *   (no name and password in it) and `headers` (in the example of the page, not in its list of fields).
 *   Otherwise `400` `validation_error`.
 * - `agentId` is `bc-<uuid>`. The same `agentId` again answers `409` `agent_id_conflict`.
 * - An error is `{ error: { code, message } }`.
 * - The answer is `{ agent: { id, url: https://cursor.com/agents/<id>, … }, run: { id, status: CREATING } }`.
 *   The page does not say its status: the fake answers `200`, and the worker takes any `2xx`.
 *
 * `next.lose`: the fake starts the agent, then closes the connection with no answer, as a network that
 * drops the answer does.
 */

export type AgentCall = { headers: IncomingMessage['headers']; body: string; parsed?: Record<string, any> };

export const MCP_SERVERS_MAX = 50;

export async function fakeCursor(keys: readonly string[]): Promise<{
  server: Server;
  /** Each call that reached the fake, accepted or not. */
  calls: AgentCall[];
  /** The agents the fake started, by their id. */
  agents: Map<string, Record<string, any>>;
  /** A sender that sends a call of `https://api.cursor.com` to this fake, on the loopback. */
  send: Send;
  /** What the next answer is: `undefined` answers as the documentation says. */
  next: { status?: number; body?: string; lose?: boolean };
}> {
  const calls: AgentCall[] = [];
  const agents = new Map<string, Record<string, any>>();
  const next: { status?: number; body?: string; lose?: boolean } = {};
  const keyOf = (authorization: string | undefined): string | undefined => {
    if (authorization?.startsWith('Bearer ')) return authorization.slice('Bearer '.length);
    if (authorization?.startsWith('Basic ')) {
      const [name, password] = Buffer.from(authorization.slice('Basic '.length), 'base64').toString('utf8').split(':');
      return password === '' ? name : undefined;
    }

    return undefined;
  };
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
    request.on('end', () => {
      const answer = (status: number, json: unknown): void => {
        response.writeHead(status, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify(json));
      };
      const refuse = (status: number, code: string, message: string): void =>
        answer(status, { error: { code, message } });
      const call: AgentCall = { headers: request.headers, body };
      calls.push(call);
      try {
        call.parsed = JSON.parse(body) as Record<string, any>;
      } catch {
        // Read below: a body that is not JSON is refused.
      }
      if (request.method !== 'POST' || request.url !== '/v1/agents') return refuse(404, 'not_found', 'Not found');
      if (next.status !== undefined) {
        response.writeHead(next.status, { 'Content-Type': 'application/json' });
        response.end(next.body ?? '{}');

        return;
      }
      const key = keyOf(request.headers.authorization);
      if (key === undefined || !keys.includes(key)) return refuse(401, 'unauthorized', 'Invalid API key');
      const parsed = call.parsed;
      if (parsed === undefined) return refuse(400, 'missing_body', 'The body is not JSON');
      const invalid = (message: string): void => refuse(400, 'validation_error', message);
      if (typeof parsed.prompt?.text !== 'string') return invalid('prompt.text is required');
      if (parsed.name !== undefined && (typeof parsed.name !== 'string' || parsed.name.length > 100)) {
        return invalid('name is 100 characters at most');
      }
      if (parsed.repos !== undefined) {
        if (!Array.isArray(parsed.repos) || parsed.repos.length > 500) return invalid('repos is 500 at most');
        for (const repo of parsed.repos) {
          if (typeof repo?.url !== 'string') return invalid('repos[].url is required');
          if (repo.startingRef !== undefined && typeof repo.startingRef !== 'string') return invalid('startingRef');
        }
      }
      if (parsed.mcpServers !== undefined) {
        const servers = parsed.mcpServers as unknown[];
        if (!Array.isArray(servers) || servers.length > MCP_SERVERS_MAX) return invalid('mcpServers is 50 at most');
        const names = new Set<string>();
        for (const each of servers as Record<string, any>[]) {
          if (typeof each?.name !== 'string' || names.has(each.name)) return invalid('mcpServers[].name is unique');
          names.add(each.name);
          if (each.type !== undefined && !['http', 'sse', 'stdio'].includes(each.type)) return invalid('type');
          if (each.url !== undefined) {
            const url = new URL(String(each.url));
            if (url.username !== '' || url.password !== '') return invalid('url takes no name and password');
          }
        }
      }
      const id = parsed.agentId ?? `bc-${crypto.randomUUID()}`;
      if (!/^bc-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(String(id))) {
        return invalid('agentId is bc-<uuid>');
      }
      if (agents.has(id)) return refuse(409, 'agent_id_conflict', 'An agent with this id exists');
      const at = new Date().toISOString();
      const run = { id: `run-${crypto.randomUUID()}`, agentId: id, status: 'CREATING', createdAt: at, updatedAt: at };
      const agent = {
        id,
        name: parsed.name ?? 'Agent',
        status: 'ACTIVE',
        env: { type: 'cloud' },
        repos: parsed.repos ?? [],
        workOnCurrentBranch: parsed.workOnCurrentBranch ?? false,
        autoCreatePR: parsed.autoCreatePR ?? false,
        url: `https://cursor.com/agents/${id}`,
        createdAt: at,
        updatedAt: at,
        latestRunId: run.id,
      };
      agents.set(id, { ...agent, mcpServers: parsed.mcpServers });
      if (next.lose === true) {
        delete next.lose;
        request.socket.destroy();

        return;
      }

      return answer(200, { agent, run });
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const sender = createSender({
    request: httpRequest as unknown as typeof httpsRequest,
    allows: () => true,
    timeoutMs: 2_000,
  });
  // The worker keeps only the origin of Cursor: the fake takes its place on the loopback here, and
  // nowhere in the code of the worker.
  const send: Send = (url, headers, body, options) =>
    sender(
      url.startsWith(`${CURSOR_ORIGIN}/`) ? `${origin}${url.slice(CURSOR_ORIGIN.length)}` : url,
      headers,
      body,
      options,
    );

  return { server, calls, agents, send, next };
}
