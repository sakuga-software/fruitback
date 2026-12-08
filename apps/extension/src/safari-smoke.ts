/**
 * The checks of the smoke test of the Safari build (FRU-767). `safari-smoke.ts` at the root of the
 * package builds the app with `xcodebuild`, unsigned, reads what the build wrote, and gives it to
 * `checkSafariBundle`. The checks read only the text and the lists the runner gives them, so
 * `safari-smoke.test.ts` runs them on Linux, with no Xcode.
 *
 * What a check proves: the app and its extension are in the bundle, with the ids, the version and
 * the macOS of `safari-xcode.ts`; the extension carries every file of the Safari build, unchanged;
 * the manifest it carries is the one Safari needs; and nothing was signed with an identity.
 * What it does not prove: that Safari loads the extension. The checklist does that, by hand
 * (`docs/decisions/extension.md`, « Safari »).
 */

import { SAFARI_MIN_VERSION } from './browser-family.ts';
import { SAFARI_BUNDLE_ID, SAFARI_MACOS_MIN } from './safari-xcode.ts';

/** The folder of the extension inside the app, as the converter names it. */
export const APPEX = 'Contents/PlugIns/Fruitback Extension.appex';

/** What Safari looks for in the `Info.plist` of an extension that carries a web extension. */
export const SAFARI_EXTENSION_POINT = 'com.apple.Safari.web-extension';

/** What the runner read from the build. Paths are relative to the folder they name. */
export interface SafariBuild {
  /** The `Info.plist` of `Fruitback.app`, as JSON (`plutil -convert json`). */
  appInfo: Record<string, unknown>;
  /** The `Info.plist` of the extension, or `undefined` when the app has none. */
  extensionInfo: Record<string, unknown> | undefined;
  /** Every file of `Fruitback.app`, relative to it (`Contents/MacOS/Fruitback`, …). */
  appFiles: readonly string[];
  /** Every file of `.output/safari-mv3`, with its SHA-256. */
  built: ReadonlyMap<string, string>;
  /** Every file of `<APPEX>/Contents/Resources`, with its SHA-256. */
  bundled: ReadonlyMap<string, string>;
  /** The text of `<APPEX>/Contents/Resources/manifest.json`, or `undefined` when there is none. */
  manifestText: string | undefined;
  /** What `codesign -dv` prints for the app and for the extension. */
  codesign: { app: string; extension: string };
}

/** What the bundle must say. `version` is the one of `package.json`. */
export interface Expected {
  version: string;
  bundleId?: string;
  macosMin?: string;
  safariMin?: string;
}

/** One check, and what it saw when it failed. */
export interface Check {
  name: string;
  ok: boolean;
  detail?: string;
}

/** Runs every check on the build. None of them stops the others. */
export function checkSafariBundle(build: SafariBuild, expected: Expected): Check[] {
  const bundleId = expected.bundleId ?? SAFARI_BUNDLE_ID;
  const macosMin = expected.macosMin ?? SAFARI_MACOS_MIN;
  const safariMin = expected.safariMin ?? SAFARI_MIN_VERSION;
  const checks: Check[] = [];
  const check = (name: string, ok: boolean, detail?: string) => {
    checks.push(ok ? { name, ok } : { name, ok, detail });
  };
  const files = new Set(build.appFiles);
  const ext = build.extensionInfo;

  // The app.
  const app = build.appInfo;
  check(
    'the app is an application',
    app.CFBundlePackageType === 'APPL',
    `CFBundlePackageType: ${app.CFBundlePackageType}`,
  );
  check(`the app is ${bundleId}`, app.CFBundleIdentifier === bundleId, `CFBundleIdentifier: ${app.CFBundleIdentifier}`);
  check(
    `the app is version ${expected.version}`,
    app.CFBundleShortVersionString === expected.version,
    `CFBundleShortVersionString: ${app.CFBundleShortVersionString}`,
  );
  check(
    `the app asks for macOS ${macosMin}`,
    app.LSMinimumSystemVersion === macosMin,
    `LSMinimumSystemVersion: ${app.LSMinimumSystemVersion}`,
  );
  check(
    'the app has its executable',
    typeof app.CFBundleExecutable === 'string' && files.has(`Contents/MacOS/${app.CFBundleExecutable}`),
    `CFBundleExecutable: ${app.CFBundleExecutable}`,
  );

  // The extension inside it.
  check(`the app carries ${APPEX}`, ext !== undefined, 'no Info.plist there');
  if (ext !== undefined) {
    const point = (ext.NSExtension as Record<string, unknown> | undefined)?.NSExtensionPointIdentifier;
    check(
      `the extension is a Safari web extension`,
      point === SAFARI_EXTENSION_POINT,
      `NSExtensionPointIdentifier: ${point}`,
    );
    check(
      `the extension is ${bundleId}.Extension`,
      ext.CFBundleIdentifier === `${bundleId}.Extension`,
      `CFBundleIdentifier: ${ext.CFBundleIdentifier}`,
    );
    check(
      `the extension is version ${expected.version}`,
      ext.CFBundleShortVersionString === expected.version,
      `CFBundleShortVersionString: ${ext.CFBundleShortVersionString}`,
    );
    check(
      `the extension asks for macOS ${macosMin}`,
      ext.LSMinimumSystemVersion === macosMin,
      `LSMinimumSystemVersion: ${ext.LSMinimumSystemVersion}`,
    );
    check(
      'the extension has its executable',
      typeof ext.CFBundleExecutable === 'string' && files.has(`${APPEX}/Contents/MacOS/${ext.CFBundleExecutable}`),
      `CFBundleExecutable: ${ext.CFBundleExecutable}`,
    );
  }

  // The files of the Safari build, in the extension.
  const missing = [...build.built.keys()].filter((path) => !build.bundled.has(path));
  const changed = [...build.built].filter(
    ([path, hash]) => build.bundled.has(path) && build.bundled.get(path) !== hash,
  );
  check(
    `the extension carries the ${build.built.size} files of the Safari build`,
    build.built.size > 0 && missing.length === 0,
    build.built.size === 0 ? 'the Safari build is empty' : `missing: ${missing.join(', ')}`,
  );
  check('each of them unchanged', changed.length === 0, `changed: ${changed.map(([path]) => path).join(', ')}`);

  // The manifest the extension carries.
  checks.push(...checkManifest(build, expected.version, safariMin));

  // Nothing signed with an identity. The linker of Apple silicon gives every binary an ad hoc
  // signature of its own (`flags=0x20002(adhoc,linker-signed)`): that one names no team and no
  // authority. A binary with no signature at all passes too.
  for (const [who, root] of [
    ['app', ''],
    ['extension', `${APPEX}/`],
  ] as const) {
    const sealed = [`${root}Contents/_CodeSignature/CodeResources`, `${root}Contents/embedded.provisionprofile`].filter(
      (path) => files.has(path),
    );
    check(`the ${who} has no signature and no profile`, sealed.length === 0, `found: ${sealed.join(', ')}`);
    const printed = build.codesign[who];
    check(
      `codesign names no team for the ${who}`,
      (/^TeamIdentifier=not set$/m.test(printed) || /code object is not signed at all/.test(printed)) &&
        !/^Authority=/m.test(printed),
      printed
        .split('\n')
        .filter((line) => /^(TeamIdentifier|Authority|Signature)=/.test(line))
        .join('; ') || printed,
    );
  }

  return checks;
}

/** The value at `path` in a parsed JSON, or `undefined` when a step is missing. */
function at(value: unknown, ...path: string[]): unknown {
  let here = value;
  for (const key of path) {
    if (typeof here !== 'object' || here === null) return undefined;
    here = (here as Record<string, unknown>)[key];
  }
  return here;
}

function checkManifest(build: SafariBuild, version: string, safariMin: string): Check[] {
  const checks: Check[] = [];
  const check = (name: string, ok: boolean, detail?: string) => {
    checks.push(ok ? { name, ok } : { name, ok, detail });
  };
  const raw = build.manifestText;
  let manifest: unknown;
  try {
    manifest = JSON.parse(raw ?? '');
  } catch {
    check(
      'the extension carries a manifest.json that parses',
      false,
      raw === undefined ? 'no manifest.json' : 'not JSON',
    );
    return checks;
  }

  check(
    'the manifest is MV3',
    at(manifest, 'manifest_version') === 3,
    `manifest_version: ${at(manifest, 'manifest_version')}`,
  );
  check(
    `the manifest is version ${version}`,
    at(manifest, 'version') === version,
    `version: ${at(manifest, 'version')}`,
  );
  check(
    `the manifest tells Safari its minimum, ${safariMin}`,
    at(manifest, 'browser_specific_settings', 'safari', 'strict_min_version') === safariMin,
    `browser_specific_settings: ${JSON.stringify(at(manifest, 'browser_specific_settings'))}`,
  );
  const permissions = at(manifest, 'permissions');
  check(
    'the manifest asks for no side panel',
    at(manifest, 'side_panel') === undefined && !(Array.isArray(permissions) && permissions.includes('sidePanel')),
    `side_panel: ${JSON.stringify(at(manifest, 'side_panel'))}, permissions: ${JSON.stringify(permissions)}`,
  );

  const icons = at(manifest, 'icons');
  const named: [string, unknown][] = [
    ['background.service_worker', at(manifest, 'background', 'service_worker')],
    ['action.default_popup', at(manifest, 'action', 'default_popup')],
    ['options_ui.page', at(manifest, 'options_ui', 'page')],
    ...Object.entries(typeof icons === 'object' && icons !== null ? icons : {}).map(
      ([size, path]): [string, unknown] => [`icons.${size}`, path],
    ),
  ];
  const locale = at(manifest, 'default_locale');
  if (typeof locale === 'string') named.push(['default_locale', `_locales/${locale}/messages.json`]);
  const absent = named.filter(([, path]) => typeof path !== 'string' || !build.bundled.has(path));
  check(
    'each file the manifest names is in the extension',
    absent.length === 0,
    absent.map(([key, path]) => `${key}: ${path}`).join(', '),
  );

  return checks;
}
