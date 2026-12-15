import { chmod, readFile, rm } from 'node:fs/promises';
import { build } from 'esbuild';

/**
 * One file with no dependency, `dist/fruitback.js`, that `bin` names in the tarball. A consumer
 * runs it with Node 22 or later, which has `fetch` and `parseArgs`.
 */

const OUT = 'dist/fruitback.js';

await rm('dist', { recursive: true, force: true });
await build({
  entryPoints: ['src/bin.ts'],
  outfile: OUT,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  legalComments: 'none',
});
await chmod(OUT, 0o755);

const first = (await readFile(OUT, 'utf8')).split('\n', 1)[0];
if (first !== '#!/usr/bin/env node')
  throw new Error(`${OUT} starts with ${first}, not the line that runs it with node`);
