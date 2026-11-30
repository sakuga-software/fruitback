import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

/**
 * The policy the console container writes when it starts (FRU-222, FRU-756): `entrypoint.sh` runs
 * here, on a copy whose two folders are a folder of the test, and the policy it wrote is read.
 */
const CONSOLE = new URL('../', import.meta.url);

function policyOf(env: Record<string, string>): { connect: string[]; line: string; failed?: string } {
  // A name with no « fruitback » in it, and one pass: on Linux the folder is in /tmp, and a second
  // replacement of « /tmp/fruitback » would hit the path the first one wrote.
  const root = mkdtempSync(join(tmpdir(), 'console-csp-'));
  try {
    const script = readFileSync(new URL('entrypoint.sh', CONSOLE), 'utf8').replace(
      /\/etc\/fruitback\/|\/tmp\/fruitback/g,
      (path) => (path === '/etc/fruitback/' ? `${root}/etc/` : `${root}/out`),
    );
    execFileSync('mkdir', ['-p', `${root}/etc`]);
    writeFileSync(`${root}/etc/console.conf.template`, readFileSync(new URL('nginx.conf.template', CONSOLE), 'utf8'));
    writeFileSync(`${root}/entrypoint.sh`, script);
    try {
      execFileSync('sh', [`${root}/entrypoint.sh`, 'true'], {
        env: { PATH: process.env.PATH ?? '', ...env },
        stdio: 'pipe',
      });
    } catch (error) {
      return { connect: [], line: '', failed: String((error as { stderr?: Buffer }).stderr ?? error) };
    }
    const server = readFileSync(`${root}/out/console.conf`, 'utf8');
    const line = /connect-src [^;]*;/.exec(server)?.[0] ?? '';

    return {
      connect: line
        .replace(/^connect-src |;$/g, '')
        .split(/\s+/)
        .filter(Boolean),
      line,
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('the policy of the console, written when its container starts (FRU-756)', () => {
  it('lets the console of the Cloud call its worker and the EU host of PostHog, and nothing more', () => {
    assert.deepEqual(policyOf({ FRUITBACK_API: 'https://api.fruitback.com' }).connect, [
      "'self'",
      'https://api.fruitback.com',
      'https://eu.i.posthog.com',
    ]);
    assert.deepEqual(
      policyOf({ FRUITBACK_API: 'https://api.fruitback.com', FRUITBACK_POSTHOG_HOST: 'https://ph.fruitback.com' })
        .connect,
      ["'self'", 'https://api.fruitback.com', 'https://ph.fruitback.com'],
    );
  });

  it('names no host of PostHog on a self-hosted console, whatever is set', () => {
    // Written as before FRU-756, to the character: the checks of the image in CI read this line.
    assert.equal(
      policyOf({ FRUITBACK_API: 'https://feedback.acme.dev' }).line,
      "connect-src 'self' https://feedback.acme.dev;",
    );
    assert.deepEqual(policyOf({ FRUITBACK_API: 'https://feedback.acme.dev' }).connect, [
      "'self'",
      'https://feedback.acme.dev',
    ]);
    assert.deepEqual(
      policyOf({ FRUITBACK_API: 'https://feedback.acme.dev', FRUITBACK_POSTHOG_HOST: 'https://eu.i.posthog.com' })
        .connect,
      ["'self'", 'https://feedback.acme.dev'],
    );
  });

  it('refuses a host of PostHog that would add another source to the policy', () => {
    for (const host of [
      "https://eu.i.posthog.com 'unsafe-inline'",
      'http://eu.i.posthog.com',
      'https://eu.i.posthog.com/x',
      'https://a;b',
    ]) {
      const { failed } = policyOf({ FRUITBACK_API: 'https://api.fruitback.com', FRUITBACK_POSTHOG_HOST: host });
      assert.match(failed ?? '', /FRUITBACK_POSTHOG_HOST is not an https:\/\/ address with no path/, host);
    }
  });
});
