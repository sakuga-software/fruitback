import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, it } from 'node:test';

/**
 * The tarball of `@fruitback/cli` as a consumer gets it: packed by pnpm, installed by npm, and run by
 * the name of its `bin`. The tests of `cli.test.ts` run the sources, and a `bin` that names a file
 * the tarball does not hold passes all of them.
 */

const run = promisify(execFile);
const root = fileURLToPath(new URL('..', import.meta.url));
const workspace = join(root, '..', '..');

describe('the tarball of @fruitback/cli', () => {
  it('installs a `fruitback` command that runs with no other package', async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'fruitback-cli-consumer-'));
    try {
      await rm(join(root, 'dist'), { recursive: true, force: true });
      await run('pnpm', ['--filter', './packages/cli', 'pack', '--pack-destination', scratch], {
        cwd: workspace,
        shell: true,
      });
      const [tarball, ...others] = (await readdir(scratch)).filter((name) => name.endsWith('.tgz'));
      assert.ok(tarball !== undefined && others.length === 0, 'one tarball');

      const files = (await run('tar', ['-tzf', join(scratch, tarball)])).stdout.split('\n');
      assert.ok(files.includes('package/dist/fruitback.js'), files.join(', '));
      assert.ok(files.includes('package/LICENSE'), files.join(', '));
      assert.ok(!files.some((file) => file.startsWith('package/src/')), 'the sources stay out of the tarball');

      const manifest = JSON.parse(
        (await run('tar', ['-xzOf', join(scratch, tarball), 'package/package.json'])).stdout,
      ) as {
        bin: Record<string, string>;
        dependencies?: Record<string, string>;
        repository: { url: string; directory: string };
      };
      assert.deepEqual(manifest.bin, { fruitback: './dist/fruitback.js' });
      assert.equal(manifest.dependencies, undefined);
      assert.equal(manifest.repository.directory, 'packages/cli');
      assert.equal(manifest.repository.url, 'git+https://github.com/sakuga-software/fruitback.git');

      const readme = (await run('tar', ['-xzOf', join(scratch, tarball), 'package/README.md'])).stdout;
      assert.ok(readme.includes('npm i -g @fruitback/cli\n'), 'the README says how to install it');

      await writeFile(join(scratch, 'package.json'), JSON.stringify({ name: 'consumer', private: true }));
      await run('npm', ['install', '--no-audit', '--no-fund', `./${tarball}`], { cwd: scratch, shell: true });
      const bin = join(scratch, 'node_modules', '.bin', 'fruitback');
      const version = await run(bin, ['--version'], { env: { ...process.env, FRUITBACK_URL: '', FRUITBACK_KEY: '' } });
      assert.match(version.stdout.trim(), /^\d+\.\d+\.\d+/u);
      const refused = await run(bin, ['tools'], {
        env: { ...process.env, FRUITBACK_URL: '', FRUITBACK_KEY: '', HOME: scratch, XDG_CONFIG_HOME: '' },
      }).then(
        () => assert.fail('a run with no key must exit with an error'),
        (error: { code: number; stderr: string }) => error,
      );
      assert.equal(refused.code, 1);
      assert.match(refused.stderr, /fruitback login/u);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });
});
