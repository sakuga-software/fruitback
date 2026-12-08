import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { APPEX, type SafariBuild, checkSafariBundle } from './safari-smoke.ts';

/**
 * A build in the shape `xcodebuild` wrote on 2026-12-03 (Xcode 26.6, Fruitback 0.9.0, unsigned).
 * Each test plants one defect in a copy and reads which checks fail: the good build is the control.
 */
function goodBuild(): SafariBuild {
  const manifest = {
    manifest_version: 3,
    version: '0.9.0',
    icons: { 16: 'icon/16.png', 128: 'icon/128.png' },
    default_locale: 'en',
    permissions: ['storage', 'scripting', 'activeTab', 'alarms', 'contextMenus'],
    action: { default_title: 'Fruitback', default_popup: 'popup.html' },
    browser_specific_settings: { safari: { strict_min_version: '16.4' } },
    background: { service_worker: 'background.js' },
    options_ui: { page: 'options.html' },
  };
  const manifestText = JSON.stringify(manifest);
  const files = new Map([
    ['manifest.json', 'm1'],
    ['background.js', 'b1'],
    ['popup.html', 'p1'],
    ['options.html', 'o1'],
    ['icon/16.png', 'i16'],
    ['icon/128.png', 'i128'],
    ['_locales/en/messages.json', 'en'],
    ['content-scripts/page.js', 'c1'],
  ]);
  const linkerSigned = (name: string) =>
    [
      `Identifier=${name}`,
      'CodeDirectory v=20400 size=962 flags=0x20002(adhoc,linker-signed) hashes=27+0 location=embedded',
      'Signature=adhoc',
      'TeamIdentifier=not set',
      'Sealed Resources=none',
    ].join('\n');

  return {
    appInfo: {
      CFBundlePackageType: 'APPL',
      CFBundleIdentifier: 'com.sakuga-software.fruitback',
      CFBundleShortVersionString: '0.9.0',
      LSMinimumSystemVersion: '12.0',
      CFBundleExecutable: 'Fruitback',
    },
    extensionInfo: {
      CFBundlePackageType: 'XPC!',
      CFBundleIdentifier: 'com.sakuga-software.fruitback.Extension',
      CFBundleShortVersionString: '0.9.0',
      LSMinimumSystemVersion: '12.0',
      CFBundleExecutable: 'Fruitback Extension',
      NSExtension: {
        NSExtensionPointIdentifier: 'com.apple.Safari.web-extension',
        NSExtensionPrincipalClass: 'Fruitback_Extension.SafariWebExtensionHandler',
      },
    },
    appFiles: [
      'Contents/Info.plist',
      'Contents/MacOS/Fruitback',
      `${APPEX}/Contents/Info.plist`,
      `${APPEX}/Contents/MacOS/Fruitback Extension`,
      ...[...files.keys()].map((path) => `${APPEX}/Contents/Resources/${path}`),
    ],
    built: files,
    bundled: new Map(files),
    manifestText,
    codesign: { app: linkerSigned('Fruitback'), extension: linkerSigned('Fruitback Extension') },
  };
}

const failed = (build: SafariBuild) =>
  checkSafariBundle(build, { version: '0.9.0' })
    .filter((check) => !check.ok)
    .map((check) => check.name);

const withManifest = (change: (manifest: Record<string, unknown>) => void): SafariBuild => {
  const build = goodBuild();
  const manifest = JSON.parse(build.manifestText ?? '') as Record<string, unknown>;
  change(manifest);
  return { ...build, manifestText: JSON.stringify(manifest) };
};

describe('the smoke test of the Xcode build of Safari (FRU-767)', () => {
  it('passes a build that holds what it must, and runs every check', () => {
    const checks = checkSafariBundle(goodBuild(), { version: '0.9.0' });

    assert.deepEqual(
      checks.filter((check) => !check.ok),
      [],
    );
    assert.equal(checks.length, 22);
  });

  it('fails the app the converter names with a capital, which xcodebuild would refuse to embed', () => {
    const build = goodBuild();
    build.appInfo = { ...build.appInfo, CFBundleIdentifier: 'com.sakuga-software.Fruitback' };

    assert.deepEqual(failed(build), ['the app is com.sakuga-software.fruitback']);
  });

  it('fails the version and the macOS the converter writes when nobody corrects them', () => {
    const build = goodBuild();
    build.appInfo = { ...build.appInfo, CFBundleShortVersionString: '1.0', LSMinimumSystemVersion: '26.5' };
    build.extensionInfo = { ...build.extensionInfo, LSMinimumSystemVersion: '10.14' };

    assert.deepEqual(failed(build), [
      'the app is version 0.9.0',
      'the app asks for macOS 12.0',
      'the extension asks for macOS 12.0',
    ]);
  });

  it('fails an app that carries no extension, or one Safari would not read', () => {
    assert.deepEqual(failed({ ...goodBuild(), extensionInfo: undefined }), [`the app carries ${APPEX}`]);

    const build = goodBuild();
    build.extensionInfo = {
      ...build.extensionInfo,
      NSExtension: { NSExtensionPointIdentifier: 'com.apple.share-services' },
    };
    assert.deepEqual(failed(build), ['the extension is a Safari web extension']);
  });

  it('fails an app whose executable is not in the bundle', () => {
    const build = goodBuild();
    build.appFiles = build.appFiles.filter((path) => path !== 'Contents/MacOS/Fruitback');

    assert.deepEqual(failed(build), ['the app has its executable']);
  });

  it('fails a file of the Safari build that is missing from the extension, or that differs', () => {
    const missing = goodBuild();
    const bundled = new Map(missing.bundled);
    bundled.delete('content-scripts/page.js');
    assert.deepEqual(failed({ ...missing, bundled }), ['the extension carries the 8 files of the Safari build']);

    const stale = goodBuild();
    assert.deepEqual(failed({ ...stale, bundled: new Map([...stale.bundled, ['background.js', 'b0']]) }), [
      'each of them unchanged',
    ]);
  });

  it('fails an empty Safari build, which would otherwise pass by checking nothing', () => {
    const build = goodBuild();

    assert.ok(failed({ ...build, built: new Map() }).includes('the extension carries the 0 files of the Safari build'));
  });

  it('fails a manifest that asks for a side panel, or that does not tell Safari its minimum', () => {
    assert.deepEqual(
      failed(
        withManifest((manifest) => {
          manifest.side_panel = { default_path: 'sidepanel.html' };
        }),
      ),
      ['the manifest asks for no side panel'],
    );
    assert.deepEqual(
      failed(
        withManifest((manifest) => {
          manifest.permissions = ['storage', 'sidePanel'];
        }),
      ),
      ['the manifest asks for no side panel'],
    );
    assert.deepEqual(
      failed(
        withManifest((manifest) => {
          delete manifest.browser_specific_settings;
        }),
      ),
      ['the manifest tells Safari its minimum, 16.4'],
    );
  });

  it('fails a manifest that names a file the extension does not carry', () => {
    assert.deepEqual(
      failed(
        withManifest((manifest) => {
          manifest.action = { default_popup: 'missing.html' };
          manifest.default_locale = 'de';
        }),
      ),
      ['each file the manifest names is in the extension'],
    );
  });

  it('fails an extension with no manifest, and stops reading it there', () => {
    assert.deepEqual(failed({ ...goodBuild(), manifestText: undefined }), [
      'the extension carries a manifest.json that parses',
    ]);
  });

  it('fails a bundle signed with an identity or a profile', () => {
    const profile = goodBuild();
    profile.appFiles = [...profile.appFiles, `${APPEX}/Contents/embedded.provisionprofile`];
    assert.deepEqual(failed(profile), ['the extension has no signature and no profile']);

    const signed = goodBuild();
    signed.appFiles = [...signed.appFiles, 'Contents/_CodeSignature/CodeResources'];
    signed.codesign = {
      ...signed.codesign,
      app: 'Authority=Apple Development: Someone (0000000000)\nTeamIdentifier=0000000000\nSignature size=4797',
    };
    assert.deepEqual(failed(signed), ['the app has no signature and no profile', 'codesign names no team for the app']);
  });

  it('passes a binary with no signature at all', () => {
    const build = goodBuild();
    build.codesign = { ...build.codesign, extension: 'Fruitback Extension.appex: code object is not signed at all' };

    assert.deepEqual(failed(build), []);
  });
});
