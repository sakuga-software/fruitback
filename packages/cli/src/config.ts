import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { CliError, type Connection, mcpUrl } from './client.ts';

/**
 * Where the CLI keeps the address of the worker and the agent key: `$XDG_CONFIG_HOME/fruitback/
 * config.json`, or `~/.config/fruitback/config.json`. The file is readable by its owner only (0600).
 * `FRUITBACK_URL` and `FRUITBACK_KEY` replace what it holds, for CI.
 */

export type Env = Record<string, string | undefined>;

export function configPath(env: Env, home: string): string {
  const base =
    env.XDG_CONFIG_HOME !== undefined && env.XDG_CONFIG_HOME !== '' ? env.XDG_CONFIG_HOME : join(home, '.config');

  return join(base, 'fruitback', 'config.json');
}

export type Stored = { url?: string; key?: string };

export async function readStored(path: string): Promise<Stored> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
  try {
    const value = JSON.parse(text) as Stored;

    return {
      ...(typeof value.url === 'string' ? { url: value.url } : {}),
      ...(typeof value.key === 'string' ? { key: value.key } : {}),
    };
  } catch {
    throw new CliError(`${path} is not JSON. Run \`fruitback logout\`, then \`fruitback login\`.`);
  }
}

export async function writeStored(path: string, stored: Stored): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  // The mode of `writeFile` applies only when it makes the file: `chmod` also closes a file that was
  // there before, with a wider mode.
  await writeFile(path, `${JSON.stringify(stored, null, 2)}\n`, { mode: 0o600 });
  await chmod(path, 0o600);
}

export async function removeStored(path: string): Promise<boolean> {
  try {
    await rm(path);

    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

/**
 * The connection of this run: a flag, then the environment, then the file.
 *
 * A key of the file goes only to the worker of the file. Another worker, from `--url` or
 * `FRUITBACK_URL`, needs its own key in `FRUITBACK_KEY`: a mistyped address would get the key.
 */
export function connectionOf(stored: Stored, env: Env, urlFlag: string | undefined): Connection {
  const url = urlFlag ?? nonEmpty(env.FRUITBACK_URL) ?? stored.url;
  const given = nonEmpty(env.FRUITBACK_KEY);
  const key = given ?? stored.key;
  if (url === undefined || key === undefined) {
    throw new CliError(
      'No worker or no key. Run `fruitback login --url https://<your worker>` and paste an agent key, or set FRUITBACK_URL and FRUITBACK_KEY.',
    );
  }
  if (given === undefined && stored.url !== undefined && mcpUrl(url) !== mcpUrl(stored.url)) {
    throw new CliError(
      `The key kept by login is for ${mcpUrl(stored.url)}, not ${mcpUrl(url)}. Run \`fruitback login --url ${url}\`, or set FRUITBACK_KEY.`,
    );
  }

  return { url, key };
}

function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value === '' ? undefined : value;
}
