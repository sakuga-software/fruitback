/**
 * A client of the remote MCP server of a Fruitback worker, `POST <worker>/mcp` (docs/agents.md).
 * The server keeps no session: each call is one JSON-RPC request with the agent key, and one JSON
 * answer.
 */

export const PROTOCOL_VERSION = '2025-06-18';

export type Fetch = (input: string, init: RequestInit) => Promise<Response>;

export type Connection = { url: string; key: string };

/** A refusal that the user can act on. The CLI prints its message and exits with `code`. */
export class CliError extends Error {
  readonly code: number;
  /** The code of a JSON-RPC error of the server, when the refusal is one. */
  readonly rpcCode: number | undefined;

  constructor(message: string, code = 1, rpcCode?: number) {
    super(message);
    this.code = code;
    this.rpcCode = rpcCode;
  }
}

export type ToolInfo = { name: string; description?: string };

export type Client = {
  initialize(): Promise<{ instructions?: string; serverVersion?: string }>;
  tools(): Promise<ToolInfo[]>;
  call(tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
};

/** The address of the MCP server of a worker, from the address of the worker or of `/mcp` itself. */
export function mcpUrl(worker: string): string {
  let url: URL;
  try {
    url = new URL(worker);
  } catch {
    throw new CliError(`Not an address: ${worker}`, 2);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new CliError(`Not an http address: ${worker}`, 2);
  // Plain http sends the key in clear text: only to this machine.
  if (url.protocol === 'http:' && !isLoopback(url.hostname)) {
    throw new CliError(`${worker} is not https. Plain http is for a worker on this machine only.`, 2);
  }
  const path = url.pathname.replace(/\/+$/u, '');
  url.pathname = path.endsWith('/mcp') ? path : `${path}/mcp`;
  url.search = '';
  url.hash = '';

  return url.toString();
}

function isLoopback(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === '[::1]' ||
    /^127(?:\.\d{1,3}){3}$/u.test(hostname)
  );
}

export function createClient(connection: Connection, fetcher: Fetch = fetch): Client {
  const endpoint = mcpUrl(connection.url);
  let next = 1;

  async function rpc(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      // No `Origin`: the server refuses a request that carries one, as a browser sends it.
      response = await fetcher(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${connection.key}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'MCP-Protocol-Version': PROTOCOL_VERSION,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: next++, method, params }),
      });
    } catch (error) {
      throw new CliError(`The worker at ${endpoint} did not answer: ${(error as Error).message}`);
    }
    // The server answers 404 to a refused key when OAuth is off, and 401 when it is on.
    if (response.status === 404 || response.status === 401) {
      throw new CliError(
        `The worker refused the key. It is unknown, revoked or expired, or ${endpoint} is not a Fruitback worker. Make a key in the console, then run \`fruitback login\`.`,
      );
    }
    const text = await response.text();
    let message: { result?: Record<string, unknown>; error?: { code?: number; message?: string } };
    try {
      message = JSON.parse(text);
    } catch {
      throw new CliError(`The worker answered ${response.status} with no JSON-RPC message.`);
    }
    if (message.error !== undefined) {
      throw new CliError(message.error.message ?? `The worker answered ${response.status}.`, 1, message.error.code);
    }
    if (!response.ok || message.result === undefined) {
      throw new CliError(`The worker answered ${response.status}.`);
    }

    return message.result;
  }

  return {
    async initialize() {
      const result = await rpc('initialize', {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'fruitback-cli', version: '1' },
      });
      const server = result.serverInfo as { version?: string } | undefined;

      return {
        ...(typeof result.instructions === 'string' ? { instructions: result.instructions } : {}),
        ...(typeof server?.version === 'string' ? { serverVersion: server.version } : {}),
      };
    },
    async tools() {
      const result = await rpc('tools/list', {});

      return Array.isArray(result.tools) ? (result.tools as ToolInfo[]) : [];
    },
    async call(tool, args) {
      let result: Record<string, unknown>;
      try {
        result = await rpc('tools/call', { name: tool, arguments: args });
      } catch (error) {
        if (error instanceof CliError && error.rpcCode === -32602 && error.message.startsWith('Unknown tool')) {
          throw new CliError(
            `This key cannot use ${tool}: the key reads only, or the worker keeps no task. \`fruitback tools\` lists what it can use.`,
          );
        }
        throw error;
      }
      if (result.isError === true) {
        const content = Array.isArray(result.content) ? (result.content as { text?: unknown }[]) : [];
        throw new CliError(content.map((part) => String(part.text ?? '')).join('\n') || `${tool} failed.`);
      }
      const structured = result.structuredContent;
      if (typeof structured !== 'object' || structured === null) throw new CliError(`${tool} answered no data.`);

      return structured as Record<string, unknown>;
    },
  };
}
