import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { type Kept, adoptLanguage, chooseLanguage, loadLocale, locale, nearest, setLocale, translate } from './i18n.ts';
import { FRENCH } from './messages.fr.ts';

/**
 * The screens are read, not rendered: the console has no DOM under `node --test`.
 *
 * So the guard is on the sources. It finds every sentence a screen hands to `t` or marks with `msg`,
 * and every piece of text a screen shows with neither.
 */
const APP = new URL('./', import.meta.url);
// `confirm.tsx` is a part of two screens, `domains.tsx` a part of the Sites screen (FRU-103), and `problems.ts` holds the sentences of their failures
// (FRU-164): a sentence marked there is shown by a screen, so the guard reads them too.
// `invitation-message.ts` holds the three notices of the members screen (FRU-209).
// `sign-in-form.tsx` holds the ways to sign in, for the sign-in page and the setup (FRU-235).
// `install-options.tsx` holds the script tag and the browser of a site, for the Sites screen (FRU-239).
// `ago.ts` says how long ago something happened, for the Sites screen and My account (FRU-270).
// `writers-pick.tsx` holds « Who can leave a note? », for the Sites screen and the setup (FRU-330).
// `site-preview.tsx` holds the site itself in the preview of the setup, or why it cannot show (FRU-354).
// `workspace-logo.ts` says why a logo of a workspace is refused, for its settings (FRU-428).
// `guide-steps.ts` holds the steps of the guide of the extension, that `setup-guide.tsx` shows (FRU-486).
// `extension-here.ts` says why the extension of this browser was not connected, at step 3 (FRU-487).
// `read-problem.tsx` says why a read failed, for every screen that reads (FRU-516).
// `authorize-answer.ts` says why « Connect an agent » refused an answer (FRU-467).
// `release-banner.tsx` says a newer release to the administrator of the instance (FRU-520).
// `stages.ts` names the five stages, for every screen that shows one (FRU-508).
// `consent-banner.tsx` asks for the consent to the funnel of the Cloud, on every screen (FRU-758).
const screens = [
  // The screens, and their parts (FRU-614): a part left `routes/` and keeps its sentences.
  // FRU-621: the connectors of a plugin, each in its file of `trackers/`. Their French is no screen.
  ...['routes', 'parts', 'trackers'].flatMap((folder) =>
    readdirSync(new URL(`${folder}/`, APP))
      .map((name) => `${folder}/${name}`)
      .filter((name) => /\.tsx?$/.test(name) && !name.includes('.test.') && !name.endsWith('.fr.ts')),
  ),
  'root.tsx',
  'ui.tsx',
  'confirm.tsx',
  'domains.tsx',
  'problems.ts',
  'invitation-message.ts',
  'sign-in-form.tsx',
  'install-options.tsx',
  'ago.ts',
  'writers-pick.tsx',
  'site-preview.tsx',
  'note-status.ts',
  'workspace-logo.ts',
  'workspace-slug.ts',
  'guide-steps.ts',
  'setup-guide.tsx',
  'extension-here.ts',
  'read-problem.tsx',
  'authorize-answer.ts',
  'release-banner.tsx',
  'stages.ts',
  'consent-banner.tsx',
];
const sources = new Map(screens.map((name) => [name, readFileSync(new URL(name, APP), 'utf8')]));

/**
 * The first argument of each `t(` and `msg(`, when it is a literal. A sentence with an apostrophe is
 * written between double quotes, as the formatter leaves it: « a client's site ».
 */
function sentencesOf(source: string): string[] {
  const single = [...source.matchAll(/\b(?:t|msg)\(\s*'((?:[^'\\]|\\.)*)'/g)].map((match) =>
    (match[1] as string).replaceAll("\\'", "'"),
  );
  const double = [...source.matchAll(/\b(?:t|msg)\(\s*"((?:[^"\\]|\\.)*)"/g)].map((match) =>
    (match[1] as string).replaceAll('\\"', '"'),
  );

  return [...single, ...double];
}

const shown = new Set([...sources.values()].flatMap(sentencesOf));

describe('the words of the console (FRU-120)', () => {
  it('has French for every sentence a screen shows', () => {
    const missing = [...shown].filter((sentence) => !(sentence in FRENCH));

    assert.deepEqual(missing, []);
  });

  it('holds no French for a sentence no screen shows', () => {
    const unused = Object.keys(FRENCH).filter((sentence) => !shown.has(sentence));

    assert.deepEqual(unused, []);
  });

  it('keeps the placeholders of each sentence', () => {
    const placeholders = (text: string): string[] => [...text.matchAll(/\{\w+\}/g)].map(([name]) => name).sort();
    for (const [english, french] of Object.entries(FRENCH)) {
      assert.deepEqual(placeholders(french), placeholders(english), english);
    }
  });

  it('shows no text that did not go through t', () => {
    const loose: string[] = [];
    for (const [name, source] of sources) {
      source.split('\n').forEach((line, index) => {
        const code = line.trim();
        if (code.startsWith('//') || code.startsWith('*') || code.startsWith('/*') || code.startsWith('import '))
          return;
        // What `t` and `msg` already hold, and the class names, are not text of ours.
        const rest = line
          .replaceAll(/\b(?:t|msg)\(\s*'(?:[^'\\]|\\.)*'/g, '')
          .replaceAll(/\b(?:t|msg)\(\s*"(?:[^"\\]|\\.)*"/g, '')
          .replaceAll(/className=(?:"[^"]*"|\{`[^`]*`\})/g, '');
        const text =
          // Words between two tags, or alone on a line of JSX.
          />\s*[A-Za-z][A-Za-z ,.'’]{2,}\s*<\//.test(rest) ||
          // Words alone on a line: text between two tags that are on other lines.
          // An attribute alone on its line (`disabled`) starts with a small letter and has no space.
          /^\s+(?:[A-Z][A-Za-z ,.'’-]*|[a-z]+(?: [A-Za-z,.'’-]+){2,})[a-z.?!…]$/.test(rest) ||
          // A sentence in an attribute a person reads or hears.
          /\b(?:title|lead|label|hint|note|detail|heading|description|errorMessage|aria-label|alt)="[^"]*[A-Za-z]{3}/.test(
            rest,
          );
        if (text) loose.push(`${name}:${index + 1}: ${code}`);
      });
    }

    assert.deepEqual(loose, []);
  });

  it('finds a loose word when a screen has one, so the check above is not empty by accident', () => {
    const sample = '        <p>Hello there</p>';

    assert.ok(/>\s*[A-Za-z][A-Za-z ,.'’]{2,}\s*<\//.test(sample));
    assert.ok(shown.size > 100, `only ${shown.size} sentences were found`);
    // A sentence between double quotes is found too: one with an apostrophe is written so.
    assert.deepEqual(sentencesOf(`t("a client's site") msg('a site')`), ['a site', "a client's site"]);
  });
});

/** The body of each component of a source: a function whose name starts with a capital. */
function components(source: string): { name: string; body: string }[] {
  const found: { name: string; body: string }[] = [];
  for (const match of source.matchAll(/^(?:export default |export )?function ([A-Z]\w*)\(/gm)) {
    // Past the parameters, to the brace that opens the body: the first one at depth 0 after `)`.
    let index = (match.index ?? 0) + match[0].length - 1;
    let depth = 0;
    for (; index < source.length; index += 1) {
      if (source[index] === '(') depth += 1;
      if (source[index] === ')' && (depth -= 1) === 0) break;
    }
    const open = source.indexOf(') {', index) === index ? index + 2 : source.indexOf('{', source.indexOf(')', index));
    let end = open + 1;
    for (let braces = 1; end < source.length && braces > 0; end += 1) {
      if (source[end] === '{') braces += 1;
      if (source[end] === '}') braces -= 1;
    }
    found.push({ name: match[1] as string, body: source.slice(open, end) });
  }

  return found;
}

describe('a change of language', () => {
  it('reaches every component that shows a sentence, because each one subscribes', () => {
    const deaf: string[] = [];
    let translating = 0;
    for (const [name, source] of sources) {
      for (const component of components(source)) {
        if (!/\bt\(/.test(component.body)) continue;
        translating += 1;
        if (!component.body.includes('useLocale()')) deaf.push(`${name}: ${component.name}`);
      }
    }

    assert.deepEqual(deaf, []);
    assert.ok(translating > 15, `only ${translating} components were found, so the check above saw too little`);
  });

  it('translates nothing in what is rendered when the console is built', () => {
    // `t` reads the language of the browser, and these two are also rendered in English at the build.
    const built = components(sources.get('root.tsx') ?? '').filter(({ name }) =>
      ['Layout', 'HydrateFallback'].includes(name),
    );

    assert.deepEqual(built.map(({ name }) => name).sort(), ['HydrateFallback', 'Layout']);
    assert.deepEqual(
      built.filter(({ body }) => /\bt\(/.test(body)).map(({ name }) => name),
      [],
    );
  });

  it('never mounts a screen again: the root holds no key on the language', () => {
    const root = sources.get('root.tsx') ?? '';

    assert.equal(/key=\{(?:tag|locale)/.test(root), false);
    assert.ok(root.includes('useLocale()'));
  });
});

/** A setter whose argument holds `name: t(` before its call ends: a sentence translated in an object. */
const IN_AN_OBJECT = /\bset[A-Z]\w*\((?:[^;()]|\([^;()]*\))*?\b\w+:\s*t\(/g;

describe('a sentence kept in the state of a screen', () => {
  it('is kept in English and translated where it is shown, so it follows a change of language', () => {
    const translatedTooEarly: string[] = [];
    for (const [name, source] of sources) {
      // `setProblem(t(…))` and `useState(t(…))` freeze the words of the language of that moment.
      for (const match of source.matchAll(/\b(?:set[A-Z]\w*|useState(?:<[^>]*>)?)\(\s*(?:\(\) => )?t\(/g)) {
        translatedTooEarly.push(`${name}: ${match[0]}`);
      }
      // `setStuck({ problem: t(…) })` freezes them too, inside an object (FRU-691).
      for (const match of source.matchAll(IN_AN_OBJECT)) translatedTooEarly.push(`${name}: ${match[0]}`);
    }

    assert.deepEqual(translatedTooEarly, []);
    // The control: a sentence translated in an object handed to a setter is found, and one kept in
    // English with its values is not.
    const planted =
      'setStuck(taken ? { row: id, said: COPIED } : { row: invitation.id, problem: t(NOT_COPIED, { link }) });';
    assert.equal([...planted.matchAll(IN_AN_OBJECT)].length, 1);
    assert.equal([...'setStuck({ row: id, problem: NOT_COPIED, values: { link } });'.matchAll(IN_AN_OBJECT)].length, 0);
  });
});

/** A storage a test can read, in place of the one of a browser. */
function kept(): Kept & { values: Map<string, string> } {
  const values = new Map<string, string>();

  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
  };
}

describe('a language the account did not hear', () => {
  it('stays the language of this browser at the next visit, and is sent again', async () => {
    const storage = kept();
    void setLocale('en', false);
    const heard = await chooseLanguage('fr', async () => false, storage);
    assert.equal(heard, false);
    assert.equal(locale(), 'fr');

    // The next visit: the account still says English, and it must not take the place of the choice.
    void setLocale('en', false);
    const sent: string[] = [];
    adoptLanguage({ locale: 'en' }, async (tag) => (sent.push(tag), true), storage);
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(locale(), 'fr');
    assert.deepEqual(sent, ['fr']);

    // Heard now: the account is the reference again.
    adoptLanguage({ locale: 'en' }, async () => true, storage);
    assert.equal(locale(), 'en');
  });

  it('leaves no mark when the account took the choice, so the account is read at the next visit', async () => {
    const storage = kept();
    assert.equal(await chooseLanguage('fr', async () => true, storage), true);
    assert.equal(storage.values.size, 0);

    adoptLanguage({ locale: 'en' }, undefined, storage);
    assert.equal(locale(), 'en');
  });

  it('counts a save that throws as not heard', async () => {
    const storage = kept();
    const heard = await chooseLanguage('fr', async () => Promise.reject(new Error('down')), storage);

    assert.equal(heard, false);
    assert.equal(storage.values.size, 1);
  });
});

describe('the controls of a screen (FRU-125)', () => {
  /**
   * None stays since FRU-690: the row of a connector was a native button that opened its panel, and
   * its settings now open from a button of the kit at the end of its row.
   */
  const NATIVE_ON_PURPOSE: readonly RegExp[] = [];

  it('come from the kit, which draws them with HeroUI, and not from a native element', () => {
    const native: string[] = [];
    for (const [name, source] of sources) {
      if (name === 'ui.tsx') continue;
      for (const match of source.matchAll(/<(?:button|input|select|textarea|option|fieldset)\b/g)) {
        native.push(`${name}: ${match[0]}`);
      }
    }

    assert.deepEqual(
      native.filter((found) => !NATIVE_ON_PURPOSE.some((allowed) => allowed.test(found))),
      [],
    );
    assert.equal(native.length, NATIVE_ON_PURPOSE.length, 'an exception that no screen uses must go');
  });

  it('are built on HeroUI in the kit, with no native control there either', () => {
    const kit = sources.get('ui.tsx') ?? '';

    assert.match(kit, /from '@heroui\/react';/);
    assert.equal(/<(?:button|input|select|textarea|option)\b/.test(kit), false);
  });

  it('take no tooltip for a reason: a disabled control opens none', () => {
    for (const [name, source] of sources) {
      assert.equal(/<(?:Button|WideButton)\b[^>]*\btitle=/.test(source), false, `${name} gives a button a title`);
    }
  });
});

describe('the language of a person', () => {
  it('reads a regional tag as its language, and a language with no words as English', () => {
    assert.equal(nearest('fr-CA'), 'fr');
    assert.equal(nearest('FR'), 'fr');
    assert.equal(nearest('ja-JP'), 'en');
    assert.equal(nearest(undefined), 'en');
  });

  it('fills the values of a sentence, and shows English for a sentence with no French', async () => {
    await loadLocale('fr');
    assert.equal(translate('fr', 'Key of {person}', { person: 'Camille' }), 'Clé de Camille');
    assert.equal(translate('en', 'Key of {person}', { person: 'Camille' }), 'Key of Camille');
    assert.equal(translate('fr', 'A sentence nobody translated'), 'A sentence nobody translated');
  });
});

// FRU-287: the widget's button is « Laisser une note », and a sentence of the console that names it
// says the same. French says « note », never « feedback ».
describe('the French of the console says « note »', () => {
  it('holds no « feedback » in a French sentence', () => {
    assert.deepEqual(
      Object.values(FRENCH).filter((sentence) => /feedback/i.test(sentence)),
      [],
    );
  });
});

// FRU-516: the heading of the list and the state of one row shared the key `Connected`, so the state
// of one connector read « Connectées ».
describe('the state of one connector', () => {
  it('is singular in French, and the heading of the list has a key of its own', () => {
    assert.equal(FRENCH['Connected'], 'Connecté');
    const connectors = sources.get('routes/connectors.tsx') ?? '';
    // FRU-690: « Connected » is the state of a row or a tile; the heading of the table is its own key.
    assert.ok((sources.get('parts/connector-health.tsx') ?? '').includes("t('Connected')"));
    assert.ok((sources.get('parts/connector-catalogue.tsx') ?? '').includes("t('Connected')"));
    assert.match(connectors, /id=\{CONNECTED_TITLE\}[^]*?\{t\('Your connectors'\)\}/);
  });
});
