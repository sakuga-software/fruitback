import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APPEX, type SafariBuild, checkSafariBundle } from './src/safari-smoke.ts';

/**
 * The smoke test of the Xcode build of Safari (FRU-767): `pnpm safari:smoke`, which builds for Safari
 * and makes the Xcode project first. macOS with Xcode only; a local script, not a job of CI.
 *
 * It builds the app and its extension with `xcodebuild`, `CODE_SIGNING_ALLOWED=NO`: no identity, no
 * team, no profile, and nothing of the project changes. It uploads nothing. It then checks what the
 * bundle holds (`src/safari-smoke.ts`), prints one line per check, and fails if one fails.
 *
 *   node safari-smoke.ts [derived data folder]   # default: .output/safari-smoke, which git ignores
 *
 * Whether Safari loads the result is not checked here: that is the checklist of
 * `docs/decisions/extension.md`, « Safari », played by a person.
 */

const here = fileURLToPath(new URL('.', import.meta.url));
const { version } = JSON.parse(readFileSync(`${here}package.json`, 'utf8')) as { version: string };
const built = `${here}.output/safari-mv3`;
const project = `${here}.output/safari-xcode/Fruitback/Fruitback.xcodeproj`;
const derived = resolve(process.argv[2] ?? `${here}.output/safari-smoke`);
const app = `${derived}/Build/Products/Release/Fruitback.app`;

if (process.platform !== 'darwin') stop('the smoke test of Safari needs macOS and Xcode');
if (!existsSync(`${built}/manifest.json`)) stop(`no Safari build in ${built}: run \`pnpm build:safari\` first`);
if (!existsSync(project)) stop(`no Xcode project in ${project}: run \`pnpm safari:xcode\` first`);

const started = Date.now();
const xcode = run('xcodebuild', ['-version']).trim().replace(/\n/g, ', ');
mkdirSync(derived, { recursive: true });
const log = `${derived}/xcodebuild.log`;
try {
  writeFileSync(
    log,
    run('xcodebuild', [
      '-project',
      project,
      '-scheme',
      'Fruitback',
      '-configuration',
      'Release',
      '-destination',
      'generic/platform=macOS',
      '-derivedDataPath',
      derived,
      'CODE_SIGNING_ALLOWED=NO',
      'build',
    ]),
  );
} catch (error) {
  // xcodebuild writes the steps to stdout and its own errors (a missing scheme, a bad argument) to
  // stderr: the log keeps both.
  const { stdout, stderr } = error as { stdout?: unknown; stderr?: unknown };
  const output = `${String(stdout ?? '')}${String(stderr ?? '')}`;
  writeFileSync(log, output);
  console.error(output.split('\n').slice(-30).join('\n'));
  stop(`xcodebuild failed; the whole log is in ${log}`);
}

const plist = (path: string): Record<string, unknown> =>
  JSON.parse(run('plutil', ['-convert', 'json', '-o', '-', path])) as Record<string, unknown>;
const extensionPlist = `${app}/${APPEX}/Contents/Info.plist`;
const resources = `${app}/${APPEX}/Contents/Resources`;
const build: SafariBuild = {
  appInfo: plist(`${app}/Contents/Info.plist`),
  extensionInfo: existsSync(extensionPlist) ? plist(extensionPlist) : undefined,
  appFiles: filesOf(app),
  built: hashes(built),
  bundled: existsSync(resources) ? hashes(resources) : new Map(),
  manifestText: existsSync(`${resources}/manifest.json`)
    ? readFileSync(`${resources}/manifest.json`, 'utf8')
    : undefined,
  codesign: { app: codesign(app), extension: codesign(`${app}/${APPEX}`) },
};

const checks = checkSafariBundle(build, { version });
console.log(`${xcode}; ${app}`);
for (const check of checks) {
  console.log(check.ok ? `ok    ${check.name}` : `FAIL  ${check.name}: ${check.detail}`);
}
const failed = checks.filter((check) => !check.ok).length;
const seconds = ((Date.now() - started) / 1000).toFixed(1);
console.log(`${checks.length - failed} ok, ${failed} failed, in ${seconds} s. Nothing was signed or uploaded.`);
process.exitCode = failed === 0 ? 0 : 1;

function run(command: string, args: string[]): string {
  return execFileSync(command, args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/** What `codesign -dv` prints. It prints to stderr, and fails on a file that is not signed at all. */
function codesign(path: string): string {
  const { stdout, stderr } = spawnSync('codesign', ['-dv', path], { encoding: 'utf8' });
  return `${stdout}${stderr}`;
}

function filesOf(root: string): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)))
    .sort();
}

function hashes(root: string): Map<string, string> {
  return new Map(
    filesOf(root).map((path) => [
      path,
      createHash('sha256')
        .update(readFileSync(join(root, path)))
        .digest('hex'),
    ]),
  );
}

function stop(message: string): never {
  console.error(`safari:smoke: ${message}`);
  process.exit(1);
}
