import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { EXTENSION_EVENT, EXTENSION_GLOBAL } from './page-api.ts';

/**
 * The two names a site writes into its own build, checked against the two this extension sets.
 *
 * They are a published contract the moment `docs/install.md` tells somebody to type them, and
 * renaming either would leave every team-mode site dormant for ever — with nothing in a console to
 * say why, because a global that is never set and an extension that is not installed look the same.
 * The snippet itself was type-checked against `fruitback` when it was written; what drifts after
 * that is the name.
 */
describe('the names a team-mode site is told to use', () => {
  const install = readFileSync(fileURLToPath(new URL('../../../docs/install.md', import.meta.url)), 'utf8');

  const snippet = /### Team mode[\s\S]*?```ts\n([\s\S]*?)```/.exec(install)?.[1];

  /** A guard over an empty snippet passes. Say so here rather than discover it after a rewrite. */
  it('finds the snippet it is written to guard', () => {
    assert.ok(snippet !== undefined && snippet.length > 0, 'docs/install.md has no team-mode TypeScript snippet');
  });

  it('tells a site the global this extension actually sets', () => {
    assert.ok(snippet?.includes(`window.${EXTENSION_GLOBAL}`), `the snippet does not read window.${EXTENSION_GLOBAL}`);
  });

  it('tells a site the event this extension actually fires', () => {
    assert.ok(snippet?.includes(`'${EXTENSION_EVENT}'`), `the snippet does not listen for ${EXTENSION_EVENT}`);
  });

  // FRU-757: without it, the button of the site's widget opens the list of the page, never the panel.
  it('tells a site to pass the side panel of the extension to init, when the extension has one', () => {
    assert.ok(
      snippet?.includes('...(extension.openSidebar === undefined ? {} : { openSidebar: extension.openSidebar })'),
      'the snippet does not pass extension.openSidebar to init',
    );
  });
});

/**
 * What the main world puts on a team-mode page (FRU-757). The entrypoint binds `browser` and `window`
 * at import, so the object is read in the source, as below.
 */
describe('the API that the extension announces to a team-mode site', () => {
  const page = readFileSync(fileURLToPath(new URL('../entrypoints/page.content.ts', import.meta.url)), 'utf8');
  const api = /const api: FruitbackExtensionApi = \{([\s\S]*?)\n    \};/.exec(page)?.[1];

  it('is found where this test reads it', () => {
    assert.ok(
      api !== undefined && api.includes('transport: createRelayTransport('),
      'no API object in page.content.ts',
    );
  });

  it('carries the side panel of the widget the extension mounts, the same function', () => {
    assert.match(api ?? '', /^\s*openSidebar,$/m);
    assert.match(page, /\n {8}openSidebar,\n/);
  });
});

/**
 * The mount of a site with no session (FRU-257). An entrypoint binds `browser` and `window` at
 * import, so the option is asserted on the source, as `worlds.test.ts` reads the worlds.
 */
describe('the widget that the extension mounts with no session', () => {
  const page = readFileSync(fileURLToPath(new URL('../entrypoints/page.content.ts', import.meta.url)), 'utf8');

  it('offers no field to reply, and a widget with the relay gets the transport instead', () => {
    assert.match(page, /message\.relay === true \? \{ transport: api\.transport \} : \{ replies: false \}/);
  });
});
