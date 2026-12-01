import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readable } from './readable.ts';
import { replyLineOf } from './reply-line.ts';

/**
 * The bodies are the ones the worker writes (`reply-text.ts`, held by its `reply-text.test.ts`). The
 * console cannot import them: the worker's types do not build under the console's settings.
 */
describe('a reply of the worker, as the Activity of a note reads it (FRU-775)', () => {
  const line = {
    en: '**Ana Martin** via Fruitback · member of Acme',
    fr: '**Ana Martin** via Fruitback · membre de Acme',
  };

  it('takes the name and the person out of the first line, and the text out of its quote', () => {
    assert.deepEqual(replyLineOf(`${line.en}\n\n> The **Buy** button\n>\n> is grey`), {
      name: 'Ana Martin',
      who: 'member of Acme',
      kind: 'reply',
      text: 'The **Buy** button\n\nis grey',
    });
    assert.deepEqual(replyLineOf('**Léa** via Fruitback · non vérifié\n\n> Merci'), {
      name: 'Léa',
      who: 'non vérifié',
      kind: 'reply',
      text: 'Merci',
    });
    assert.equal(replyLineOf('**CI** via Fruitback · agent\n\n> Done')?.who, 'agent');
  });

  it('reads an edit, a withdrawal, a move and a verdict, in each language of a team', () => {
    const words = {
      en: { edited: 'Edited the note', withdrawn: 'Withdrew the note', moved: 'Moved the note' },
      fr: { edited: 'A modifié la note', withdrawn: 'A retiré la note', moved: 'A déplacé la note' },
    };
    const verdicts = {
      en: { fixed: 'Checked: looks fixed', wrong: 'Reopened: still wrong' },
      fr: { fixed: 'Vérifié : semble corrigé', wrong: 'Rouvert : toujours faux' },
    };
    for (const locale of ['en', 'fr'] as const) {
      const said = words[locale];
      assert.equal(replyLineOf(`${line[locale]}\n${said.edited}`)?.kind, 'edited');
      assert.equal(replyLineOf(`${line[locale]}\n${said.edited}`)?.text, '');
      // In a tracker the new text follows the line, quoted: the Activity keeps it (review of #1055).
      assert.deepEqual(replyLineOf(`${line[locale]}\n${said.edited}\n\n> New\n>\n> words`), {
        name: 'Ana Martin',
        who: locale === 'fr' ? 'membre de Acme' : 'member of Acme',
        kind: 'edited',
        text: 'New\n\nwords',
      });
      assert.equal(replyLineOf(`${line[locale]}\n${said.withdrawn}`)?.kind, 'withdrawn');
      assert.equal(replyLineOf(`${line[locale]}\n${said.moved}\n\n> #promo >>> #buy`)?.kind, 'moved');
      assert.equal(
        replyLineOf(`${line[locale]}\n${said.moved}\n\n> #buy\n\n\`\`\`fruitback-place\neyJhIjoxfQ\n\`\`\``)?.kind,
        'moved',
      );
      assert.deepEqual(replyLineOf(`${line[locale]}\n${verdicts[locale].fixed}`), {
        name: 'Ana Martin',
        who: locale === 'fr' ? 'membre de Acme' : 'member of Acme',
        kind: 'fixed',
        text: '',
      });
      assert.deepEqual(replyLineOf(`${line[locale]}\n${verdicts[locale].wrong}\n\n> Still **grey**`), {
        name: 'Ana Martin',
        who: locale === 'fr' ? 'membre de Acme' : 'member of Acme',
        kind: 'wrong',
        text: 'Still **grey**',
      });
    }
  });

  it('reads a reply written in a tracker as it is: none of these lines', () => {
    assert.equal(replyLineOf('We see it **too**.'), undefined);
    assert.equal(replyLineOf('**Ana** said hi'), undefined);
    // The line of the worker, then a text that is not quoted: a person typed it, and it is shown whole.
    assert.equal(replyLineOf(`${line.en}\n\nnot quoted`), undefined);
    assert.equal(replyLineOf(`${line.en}\nWithdrew the note\nand more`), undefined);
  });

  it('reads the line of a tracker that writes its lines with \\r\\n', () => {
    assert.equal(replyLineOf(`${line.en}\r\n\r\n> One\r\n> Two`)?.text, 'One\nTwo');
  });
});

describe('the words of a text without its marks of Markdown (FRU-775)', () => {
  it('takes away bold and code, and gives a link its address', () => {
    assert.equal(readable('The **Buy** button'), 'The Buy button');
    assert.equal(readable('Run `pnpm test`'), 'Run pnpm test');
    assert.equal(readable('See [the page](https://example.test/a)'), 'See https://example.test/a');
  });

  it('leaves a lone star, and markup as text', () => {
    assert.equal(readable('5 * 3 = 15'), '5 * 3 = 15');
    assert.equal(readable('**<img src=x onerror=alert(1)>**'), '<img src=x onerror=alert(1)>');
  });
});
