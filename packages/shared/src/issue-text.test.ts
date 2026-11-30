import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DETAIL_LINES,
  type DetailLine,
  TEMPLATE_VARIABLES,
  checkTemplate,
  renderTemplate,
  templateVariables,
} from './issue-text.ts';
import {
  TEAM_WORDS,
  buildIssueDescription,
  buildIssueMetadata,
  buildIssueTitle,
  buildNoteBlock,
  issueProse,
  parseNoteFromDescription,
  templateValues,
} from './markdown-description.ts';
import { minimalNoteFixture, noteFixture } from './note.fixture.ts';

const NOTE = noteFixture({
  text: 'The price wraps under the button\non a narrow window.',
  env: { userAgent: 'Mozilla/5.0 (Macintosh)', platform: 'MacIntel', locale: 'fr-FR' },
});

describe('a template of the words of an issue (FRU-744)', () => {
  it('writes each variable, and takes away a line whose variables all came out empty', () => {
    const template = '{{note.first_line}}\n\nPage · {{page.url}}\nComponent · {{component}}\nBy {{reporter}}';
    assert.equal(
      renderTemplate(template, { 'note.first_line': 'Too small', 'page.url': 'https://a.dev/cart', reporter: 'Ana' }),
      'Too small\n\nPage · https://a.dev/cart\nBy Ana',
    );
  });

  it('keeps a line with no variable, and one blank line where a line went', () => {
    assert.equal(renderTemplate('Hello\n\n{{component}}\n\nBye', {}), 'Hello\n\nBye');
    assert.equal(renderTemplate('A · {{site}} · {{client}}', { site: 'https://a.dev' }), 'A · https://a.dev ·');
  });

  it('has no logic: a condition or a loop is a variable that does not exist', () => {
    for (const name of ['#if note', '/if', 'each', 'note | upper', 'author']) {
      assert.deepEqual(checkTemplate(`{{${name}}}`, 200), {
        problem: 'unknown-variable',
        variable: name,
      });
    }
  });

  it('refuses a variable it does not know, with its name, and takes every one it lists', () => {
    assert.deepEqual(checkTemplate('By {{author}}', 200), { problem: 'unknown-variable', variable: 'author' });
    assert.equal(checkTemplate(TEMPLATE_VARIABLES.map((name) => `{{ ${name} }}`).join('\n'), 4_000), undefined);
    assert.deepEqual(templateVariables('{{note}} {{ note }} {{site}}'), ['note', 'site']);
  });

  it('refuses a line that opens a fenced block, and a template that is too long', () => {
    for (const template of ['```', 'a\n~~~json', '   ```js']) {
      assert.deepEqual(checkTemplate(template, 4_000), { problem: 'fence' }, template);
    }
    assert.equal(checkTemplate('a ``` b', 4_000), undefined);
    assert.deepEqual(checkTemplate('x'.repeat(201), 200), { problem: 'too-long' });
  });
});

describe('the edges of a template (FRU-744, mutation of #1022)', () => {
  it('takes a template of the length allowed, and not one character more', () => {
    assert.equal(checkTemplate('x'.repeat(200), 200), undefined);
    assert.deepEqual(checkTemplate('x'.repeat(201), 200), { problem: 'too-long' });
  });

  it('finds a fence after a lone carriage return, and only a run of three or more', () => {
    assert.deepEqual(checkTemplate('Words\r```', 4_000), { problem: 'fence' });
    assert.deepEqual(checkTemplate('Words\r~~~', 4_000), { problem: 'fence' });
    for (const template of ['`code` at the start of a line', '~ a tilde', '``two``']) {
      assert.equal(checkTemplate(template, 4_000), undefined, template);
    }
  });

  it('reads the end of a line of any system', () => {
    assert.equal(renderTemplate('A\r{{component}}\rB', {}), 'A\nB');
    assert.equal(renderTemplate('A\r\nB', {}), 'A\nB');
  });

  it('reads a variable with spaces inside its braces, in a line and as the whole line', () => {
    assert.equal(renderTemplate('{{ note }}', { note: 'x' }), 'x');
    assert.equal(renderTemplate('A {{ site }}', { site: 's' }), 'A s');
  });

  it('takes away a line whose values are spaces only, and writes nothing for a variable it does not know', () => {
    assert.equal(renderTemplate('C · {{component}}\nD', { component: '   ' }), 'D');
    assert.equal(renderTemplate('Hi {{author}}', {}), '');
    assert.equal(renderTemplate('{{author}} {{note}}', { note: 'x' }), 'x');
  });
});

describe('the values of the variables (FRU-744, mutation of #1022)', () => {
  /** The value the line « Element » writes, after its word. */
  const elementOf = (note: typeof NOTE) => buildIssueMetadata(note)[1]?.split(' · ').slice(1).join(' · ');

  it('writes each one from the note, the browser only when its box is ticked', () => {
    const note = noteFixture({ text: '  First line\n\nThe rest.  ', reporter: { name: 'Ana', verified: true } });
    assert.deepEqual(templateValues(note, { details: { browser: true } }), {
      note: 'First line\n\nThe rest.',
      'note.first_line': 'First line',
      'page.url': 'https://preview.acme.test/pricing?tab=annual',
      'page.path': '/pricing',
      'page.title': 'Pricing — Acme',
      element: elementOf(note),
      component: 'CheckoutCta',
      file: 'src/components/checkout-cta.tsx:42',
      reporter: 'Ana (verified)',
      viewport: '1440×900 @2×',
      browser: 'Mozilla/5.0 · macOS · fr-FR',
      site: 'https://preview.acme.test',
      client: 'acme',
    });
  });

  it('writes nothing for what the note does not have, and for an unticked box', () => {
    const minimal = minimalNoteFixture();
    assert.deepEqual(templateValues(minimal), {
      note: '',
      'note.first_line': '',
      'page.url': 'https://acme.test/',
      'page.path': '/',
      'page.title': '',
      element: elementOf(minimal),
      component: '',
      file: '',
      reporter: 'Anonymous',
      viewport: '390×844',
      browser: '',
      site: 'https://acme.test',
      client: '',
    });
    const none = Object.fromEntries(DETAIL_LINES.map((line) => [line, false]));
    const values = templateValues(NOTE, { details: none });
    assert.deepEqual(
      [values.element, values.component, values.file, values.reporter, values.viewport, values.browser],
      ['', '', '', '', '', ''],
    );
    assert.ok(
      !buildIssueMetadata(NOTE, { details: { component: false } }).some((line) => line.startsWith('**Component**')),
    );
  });

  it('writes a title on one line however many spaces and lines the template gives it', () => {
    assert.equal(buildIssueTitle(noteFixture({ text: 'A\n\nB' }), { template: { title: '{{note}}' } }), 'A B');
  });

  it('writes the words of today for a template of spaces only', () => {
    assert.deepEqual(issueProse(NOTE, { template: { description: '   ' } }), issueProse(NOTE));
  });
});

describe('the title of an issue with a template (FRU-744)', () => {
  it('writes the template on one line, and cuts it at the length of the tool', () => {
    assert.equal(
      buildIssueTitle(NOTE, { template: { title: '[{{site}}] {{note.first_line}}' } }),
      `[${new URL(NOTE.page.url).origin}] The price wraps under the button`,
    );
    const cut = buildIssueTitle(NOTE, { template: { title: '{{note}}' }, maxLength: 20 });
    assert.ok(cut.length <= 20 && cut.endsWith('…'), cut);
  });

  it('takes the title of today when the template comes out empty', () => {
    assert.equal(
      buildIssueTitle(NOTE, { template: { title: '{{component}}' }, details: { component: false } }),
      buildIssueTitle(NOTE),
    );
    assert.equal(buildIssueTitle(NOTE, { template: { title: '' } }), buildIssueTitle(NOTE));
  });
});

describe('the boxes of the technical details (FRU-744)', () => {
  it('take their line away without a template, and absent is the description of today', () => {
    const today = buildIssueMetadata(NOTE);
    assert.deepEqual(buildIssueMetadata(NOTE, { details: {} }), today);
    assert.ok(!today.some((line) => line.startsWith('**Browser**')), 'no line « Browser » before FRU-744');
    const without = buildIssueMetadata(NOTE, { details: { element: false, viewport: false, reporter: false } });
    assert.deepEqual(
      without.map((line) => /^\*\*([^*]+)\*\*/.exec(line)?.[1]),
      today
        .map((line) => /^\*\*([^*]+)\*\*/.exec(line)?.[1])
        .filter((word) => !['Element', 'Viewport', 'Reported by'].includes(word ?? '')),
    );
  });

  it('writes the browser only when the box is ticked and the site sent env', () => {
    const lines = buildIssueMetadata(NOTE, { details: { browser: true } });
    assert.ok(lines.includes('**Browser** · Mozilla/5.0 (Macintosh) · MacIntel · fr-FR'), lines.join('\n'));
    const noEnv = minimalNoteFixture();
    assert.ok(
      !buildIssueMetadata(noEnv, { details: { browser: true } }).some((line) => line.startsWith('**Browser**')),
    );
  });

  it('with a template, only empty their variable (decision 3)', () => {
    const description = buildIssueDescription(NOTE, {
      template: { description: 'Size · {{viewport}}\nText · {{note.first_line}}' },
      details: { viewport: false },
    });
    assert.ok(description.startsWith('Text · The price wraps under the button\n\n'), description);
    assert.ok(!description.includes('Size ·'));
  });
});

describe('a template that comes out empty (FRU-744, review of #1022)', () => {
  it('writes the words and the lines of today, never an issue with no text', () => {
    const options = { template: { description: '{{component}}' }, details: { component: false } };
    assert.equal(buildIssueDescription(NOTE, options), buildIssueDescription(NOTE, { details: { component: false } }));
    assert.ok(buildIssueDescription(NOTE, options).startsWith('The price wraps under the button'));
  });
});

describe('the block of the note never changes (FRU-744)', () => {
  const templates = [
    undefined,
    {
      title: '[{{site}}] {{note.first_line}}',
      description: '{{note}}\n\nPage · {{page.url}}\nComponent · {{component}}',
    },
    { description: TEMPLATE_VARIABLES.map((name) => `${name}: {{${name}}}`).join('\n') },
    { description: 'Nothing of the note at all.' },
    { description: '{{component}}' },
  ];
  /** Every box ticked, every one unticked, and each one alone unticked. */
  const boxes: (Partial<Record<DetailLine, boolean>> | undefined)[] = [
    undefined,
    Object.fromEntries(DETAIL_LINES.map((line) => [line, true])),
    Object.fromEntries(DETAIL_LINES.map((line) => [line, false])),
    ...DETAIL_LINES.map((line) => ({ [line]: false })),
  ];

  it('reads the note back from every template, every box and every language of the team', () => {
    for (const note of [NOTE, minimalNoteFixture(), noteFixture({ text: '' })]) {
      for (const template of templates) {
        for (const details of boxes) {
          for (const locale of [undefined, ...Object.keys(TEAM_WORDS)]) {
            const options = {
              ...(locale === undefined ? {} : { locale }),
              ...(template === undefined ? {} : { template }),
              ...(details === undefined ? {} : { details }),
            };
            const description = buildIssueDescription(note, options);
            assert.deepEqual(parseNoteFromDescription(description), { ok: true, note }, JSON.stringify(options));
            assert.ok(description.endsWith(`${buildNoteBlock(note)}\n`), 'the block is written last, whole');
          }
        }
      }
    }
  });
});
